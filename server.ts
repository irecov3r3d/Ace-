import express from "express";
import path from "path";
import fs from "fs-extra";
import { google } from "googleapis";
import { GoogleGenAI, Type } from "@google/genai";
import { createServer as createViteServer } from "vite";

// Initialize Gemini SDK lazily to prevent crashing on boot if key is missing
let aiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY environment variable is required");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return aiClient;
}

const app = express();
const PORT = 3000;

app.use(express.json({ limit: "50mb" }));

// In-memory status store for compilation jobs
interface CompilationJob {
  fileId: string;
  fileName: string;
  status: "pending" | "processing" | "compiled" | "failed";
  size?: number;
  nodeId?: string;
  nodeIdName?: string;
  canonicalTitle?: string;
  error?: string;
  duration?: number;
  timestamp: string;
}

const compilationJobs: Record<string, CompilationJob> = {};
const compilationLogs: Array<{ timestamp: string; level: "info" | "error" | "warn"; message: string }> = [];

function addLog(level: "info" | "error" | "warn", message: string) {
  const timestamp = new Date().toISOString();
  compilationLogs.push({ timestamp, level, message });
  console.log(`[${level.toUpperCase()}] ${message}`);
}

// Ensure output directories exist on start
const outputLessonsDir = path.join(process.cwd(), "output", "lessons");
const outputComponentsDir = path.join(process.cwd(), "output", "components");
fs.ensureDirSync(outputLessonsDir);
fs.ensureDirSync(outputComponentsDir);

// Static health check
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", time: new Date().toISOString() });
});

// Logs Endpoint
app.get("/api/logs", (req, res) => {
  res.json({
    logs: compilationLogs.slice(-200), // return last 200 logs
    stats: {
      total: Object.keys(compilationJobs).length,
      processing: Object.values(compilationJobs).filter(j => j.status === "processing").length,
      compiled: Object.values(compilationJobs).filter(j => j.status === "compiled").length,
      failed: Object.values(compilationJobs).filter(j => j.status === "failed").length,
    }
  });
});

// Reset Logs & Jobs
app.post("/api/reset", (req, res) => {
  // Clear jobs and logs safely
  Object.keys(compilationJobs).forEach(key => delete compilationJobs[key]);
  compilationLogs.length = 0;
  addLog("info", "Compiler statistics and tracking logs reset by user.");
  res.json({ success: true });
});

// Get outputs endpoint - allows viewing the files compiled inside './output/'
app.get("/api/outputs", async (req, res) => {
  try {
    const lessons = await fs.readdir(outputLessonsDir).catch(() => []);
    const components = await fs.readdir(outputComponentsDir).catch(() => []);

    const lessonFiles = await Promise.all(
      lessons.map(async (f) => {
        const stats = await fs.stat(path.join(outputLessonsDir, f));
        return { name: f, size: stats.size, type: "lesson", path: `output/lessons/${f}` };
      })
    );

    const componentFiles = await Promise.all(
      components.map(async (f) => {
        const stats = await fs.stat(path.join(outputComponentsDir, f));
        return { name: f, size: stats.size, type: "component", path: `output/components/${f}` };
      })
    );

    res.json({ lessons: lessonFiles, components: componentFiles });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Read the content of a compiled output file
app.get("/api/output-file", async (req, res) => {
  const { relativePath } = req.query;
  if (!relativePath || typeof relativePath !== "string") {
    return res.status(400).json({ error: "relativePath is required" });
  }

  // Prevent directory traversal
  const cleanPath = path.normalize(relativePath).replace(/^(\.\.(\/|\\))+/, "");
  const absolutePath = path.join(process.cwd(), cleanPath);

  if (!absolutePath.startsWith(outputLessonsDir) && !absolutePath.startsWith(outputComponentsDir)) {
    return res.status(403).json({ error: "Access denied. Can only read within ./output/" });
  }

  try {
    const exists = await fs.pathExists(absolutePath);
    if (!exists) {
      return res.status(404).json({ error: "File not found" });
    }
    const content = await fs.readFile(absolutePath, "utf-8");
    res.json({ content });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Drive: List Files in target folder matching prefix "JM-"
app.post("/api/drive/files", async (req, res) => {
  const { token, folderName = "BB Open" } = req.body;
  if (!token) {
    return res.status(400).json({ error: "Google OAuth token is required" });
  }

  try {
    // Authenticate with Google API client using in-memory bearer token
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: token });
    const drive = google.drive({ version: "v3", auth });

    addLog("info", `Searching folder "${folderName}" for JM- prefixed source files...`);

    // Find the folder ID first
    const folderRes = await drive.files.list({
      q: `mimeType = 'application/vnd.google-apps.folder' and name = '${folderName.replace(/'/g, "\\'")}' and trashed = false`,
      fields: "files(id, name)",
    });

    const folders = folderRes.data.files || [];
    if (folders.length === 0) {
      addLog("warn", `Folder "${folderName}" not found. Searching root directory instead.`);
    }

    const parentQuery = folders.length > 0 ? `'${folders[0].id}' in parents and ` : "";
    const filesRes = await drive.files.list({
      q: `${parentQuery}trashed = false`,
      fields: "files(id, name, mimeType, size, modifiedTime)",
      pageSize: 1000,
    });

    const allFiles = filesRes.data.files || [];
    // Filter files prefixed with "JM-"
    const jmFiles = allFiles.filter(f => f.name && f.name.toUpperCase().startsWith("JM-"));

    addLog("info", `Found ${jmFiles.length} files starting with "JM-" in "${folderName}".`);

    // Synchronize compilation status store
    const list = jmFiles.map(f => {
      const existing = compilationJobs[f.id];
      if (!existing) {
        compilationJobs[f.id] = {
          fileId: f.id,
          fileName: f.name || "",
          status: "pending",
          size: f.size ? parseInt(f.size) : undefined,
          timestamp: new Date().toISOString()
        };
      }
      return {
        ...compilationJobs[f.id],
        mimeType: f.mimeType,
        modifiedTime: f.modifiedTime,
      };
    });

    res.json({ files: list });
  } catch (error: any) {
    addLog("error", `Failed listing files: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

// Drive: Stream single file & Pass to Gemini Core Cognitive Engine
app.post("/api/drive/compile", async (req, res) => {
  const { token, fileId, fileName } = req.body;
  if (!token || !fileId || !fileName) {
    return res.status(400).json({ error: "Missing required parameters: token, fileId, or fileName." });
  }

  let job = compilationJobs[fileId];
  if (!job) {
    job = {
      fileId,
      fileName,
      status: "pending",
      timestamp: new Date().toISOString()
    };
    compilationJobs[fileId] = job;
  }
  job.status = "processing";
  job.error = undefined;

  const startTime = Date.now();
  addLog("info", `Initiating compilation for file [${fileName}]...`);

  try {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: token });
    const drive = google.drive({ version: "v3", auth });

    // Retrieve file metadata to determine MIME type
    const meta = await drive.files.get({
      fileId,
      fields: "id, name, mimeType, size",
    });

    const mimeType = meta.data.mimeType || "";
    job.size = meta.data.size ? parseInt(meta.data.size) : undefined;
    
    addLog("info", `Streaming file [${fileName}] content in-memory. MIME style: ${mimeType}`);

    let fileContent = "";
    if (mimeType === "application/vnd.google-apps.document") {
      // Automatic export on-the-fly for native Google Docs
      const exportRes = await drive.files.export({
        fileId,
        mimeType: "text/plain",
      }, { responseType: "text" });
      fileContent = exportRes.data as string;
    } else {
      // Standard stream protocol for files like plain text or markdown
      const getRes = await drive.files.get({
        fileId,
        alt: "media",
      }, { responseType: "text" });
      fileContent = getRes.data as string;
    }

    if (!fileContent || fileContent.trim().length === 0) {
      throw new Error("Source file content is empty or unreadable.");
    }

    addLog("info", `Successfully read ${fileContent.length} chars. Orchestrating LLM layer for [${fileName}]...`);

    // Call Gemini API through cognitive layer with schema enforcement
    const gemini = getGeminiClient();

    const systemPrompt = `You are an elite, full-stack executive modular systems compiler.
Your task is to take a raw technical research module (prefixed with "JM-") and compile it into two perfectly formatted, production-grade output files:
1. A deep, comprehensive, un-fluffed educational text/markdown lesson explaining the core architectural principles, workflows, and definitions.
2. A syntactically flawless, production-ready, fully functional interactive React/TypeScript component file (using TypeScript and styled ONLY via Tailwind CSS).

The user expects the educational content to be thorough and detailed, and the React artifact MUST be highly interactive:
- The component MUST be completely self-contained. Any state, charts, trees, interactive matrix models, step-through processes, or parameter toggles must be fully implemented inside this single file.
- It MUST import only standard React features (useState, useEffect, useMemo, useRef, etc.) and 'lucide-react' for visual icons (do not invent mock icons, use standard lucide-react names).
- Ensure zero TS syntax errors, and double check elements are closed and types are strict. Do NOT use placeholder text or mock omissions.
- Return the node_id in standard snake_case (e.g. "01_data_pipeline" or "conceptual_foundations").
- Return the node_id_name in standard PascalCase (e.g. "DataPipeline01" or "ConceptualFoundations").

Enforce this schema exactly.`;

    const modelResponse = await gemini.models.generateContent({
      model: "gemini-3.5-flash",
      contents: `COMPILE THE FOLLOWING SOURCE FILE DATA:
File Name: ${fileName}
Content:
---
${fileContent}
---`,
      config: {
        systemInstruction: systemPrompt,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            canonical_title: { type: Type.STRING, description: "Beautiful, professional, descriptive title for this module" },
            node_id: { type: Type.STRING, description: "Lower-snake-case unique ID for standard file output (e.g. '01_system_auth')" },
            node_id_name: { type: Type.STRING, description: "PascalCase alphanumeric identifier for React component name (e.g. 'SystemAuthArtifact')" },
            lesson_content: { type: Type.STRING, description: "Full comprehensive educational lesson text formatted in clean, rich Markdown" },
            tsx_component: { type: Type.STRING, description: "Flawless, compiling React/TSX component code starting with proper imports (React, Lucide-React) and default exporting the component." }
          },
          required: ["canonical_title", "node_id", "node_id_name", "lesson_content", "tsx_component"]
        }
      }
    });

    const responseText = modelResponse.text;
    if (!responseText) {
      throw new Error("No response string returned from cognitive model.");
    }

    const payload = JSON.parse(responseText.trim());
    const { canonical_title, node_id, node_id_name, lesson_content, tsx_component } = payload;

    if (!node_id || !node_id_name || !lesson_content || !tsx_component) {
      throw new Error("Cognitive response payload failed strict schema sanity validation.");
    }

    // Clean node_id and node_id_name to prevent directory traversal
    const safeNodeId = node_id.replace(/[^a-zA-Z0-9_\-]/g, "");
    const safeNodeIdName = node_id_name.replace(/[^a-zA-Z0-9_\-]/g, "");

    job.nodeId = safeNodeId;
    job.nodeIdName = safeNodeIdName;
    job.canonicalTitle = canonical_title;

    addLog("info", `Model compiled [${fileName}] successfully into: nodeId='${safeNodeId}', class='${safeNodeIdName}'. Writing files...`);

    // Write outputs to local filesystem container
    const lessonFileName = `lesson_${safeNodeId}.md`;
    const componentFileName = `${safeNodeIdName}Artifact.tsx`;

    const lessonPath = path.join(outputLessonsDir, lessonFileName);
    const componentPath = path.join(outputComponentsDir, componentFileName);

    await fs.outputFile(lessonPath, lesson_content, "utf-8");
    await fs.outputFile(componentPath, tsx_component, "utf-8");

    const duration = Date.now() - startTime;
    job.status = "compiled";
    job.duration = duration;
    compilationJobs[fileId] = job;

    addLog("info", `Workspace file writer published outputs for [${fileName}] in ${duration}ms:
  - Lessons saved: ./output/lessons/lesson_${safeNodeId}.md
  - Components saved: ./output/components/${safeNodeIdName}Artifact.tsx`);

    res.json({
      success: true,
      job,
      lessonFile: `output/lessons/${lessonFileName}`,
      componentFile: `output/components/${componentFileName}`
    });

  } catch (error: any) {
    const duration = Date.now() - startTime;
    job.status = "failed";
    job.error = error.message;
    job.duration = duration;
    compilationJobs[fileId] = job;

    addLog("error", `Compilation failed for file [${fileName}] after ${duration}ms: ${error.message}`);
    res.status(500).json({ error: error.message, job });
  }
});

// Configure Vite middleware in development and static bundle in production
async function run() {
  if (process.env.NODE_ENV !== "production") {
    addLog("info", "Starting Vite development server middleware wrapper...");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    addLog("info", "Serving static assets compiled in dist/ folder...");
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    addLog("info", `ACE Module Compiler ready and running on http://localhost:${PORT}`);
  });
}

run().catch((err) => {
  console.error("Fatal startup error in ACE engine compiler server:", err);
  process.exit(1);
});
