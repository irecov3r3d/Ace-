import React, { useState, useEffect, useRef } from "react";
import {
  googleSignIn,
  initAuth,
  logout,
} from "./auth";
import { User } from "firebase/auth";
import {
  Database,
  FolderOpen,
  FolderSearch,
  Play,
  CheckCircle2,
  XCircle,
  Loader2,
  LogOut,
  Terminal,
  FileText,
  FileCode,
  Copy,
  Check,
  RotateCcw,
  Sparkles,
  Cpu,
  BookOpen,
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  Eye
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";

interface JmFile {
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
  mimeType?: string;
  modifiedTime?: string;
}

interface LogEntry {
  timestamp: string;
  level: "info" | "error" | "warn";
  message: string;
}

interface CompileStats {
  total: number;
  processing: number;
  compiled: number;
  failed: number;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // App configurations
  const [folderName, setFolderName] = useState("BB Open");
  const [isScanning, setIsScanning] = useState(false);
  const [files, setFiles] = useState<JmFile[]>([]);
  
  // Monitoring and Logs
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stats, setStats] = useState<CompileStats>({ total: 0, processing: 0, compiled: 0, failed: 0 });
  const [isProcessingAll, setIsProcessingAll] = useState(false);
  const [currentProcessingIndex, setCurrentProcessingIndex] = useState<number | null>(null);

  // Selected file for Live Review Window
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [selectedLessonContent, setSelectedLessonContent] = useState<string | null>(null);
  const [selectedComponentContent, setSelectedComponentContent] = useState<string | null>(null);
  const [isLoadingReviewContents, setIsLoadingReviewContents] = useState(false);
  const [copiedLesson, setCopiedLesson] = useState(false);
  const [copiedComponent, setCopiedComponent] = useState(false);

  const logEndRef = useRef<HTMLDivElement>(null);

  // Listen to Auth State
  useEffect(() => {
    const unsubscribe = initAuth(
      (currentUser, currentToken) => {
        setUser(currentUser);
        setToken(currentToken);
        setNeedsAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
      }
    );
    return () => unsubscribe();
  }, []);

  // Poll Logs and Stats every 2.5 seconds
  useEffect(() => {
    let timer: NodeJS.Timeout;
    const fetchLogsAndStats = async () => {
      try {
        const res = await fetch("/api/logs");
        if (res.ok) {
          const data = await res.json();
          setLogs(data.logs || []);
          setStats(data.stats || { total: 0, processing: 0, compiled: 0, failed: 0 });
        }
      } catch (err) {
        console.error("Error pulling compiler metrics:", err);
      }
    };

    fetchLogsAndStats();
    timer = setInterval(fetchLogsAndStats, 2500);
    return () => clearInterval(timer);
  }, []);

  // Auto-scroll logs
  useEffect(() => {
    if (logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs]);

  // Handle Google Sign In popup
  const handleLogin = async () => {
    setIsLoggingIn(true);
    try {
      const result = await googleSignIn();
      if (result) {
        setToken(result.accessToken);
        setUser(result.user);
        setNeedsAuth(false);
      }
    } catch (err: any) {
      alert(`Authentication failed: ${err.message}. Please verify popup permissions.`);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (window.confirm("Disconnect security session and sign out?")) {
      await logout();
      setUser(null);
      setToken(null);
      setNeedsAuth(true);
      setFiles([]);
    }
  };

  // List Files matching prefix "JM-" in target Google Drive folder
  const handleScanFolder = async () => {
    if (!token) return;
    setIsScanning(true);
    try {
      const res = await fetch("/api/drive/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, folderName }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed checking directory structure");
      }
      const data = await res.json();
      setFiles(data.files || []);
    } catch (err: any) {
      alert(`Directory indexing failure: ${err.message}`);
    } finally {
      setIsScanning(false);
    }
  };

  // Trigger file compile
  const handleCompileFile = async (file: JmFile, index: number) => {
    if (!token) return;
    
    // Optimistically update file state to processing
    setFiles(prev => prev.map((f, i) => i === index ? { ...f, status: "processing" } : f));

    try {
      const res = await fetch("/api/drive/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          fileId: file.fileId,
          fileName: file.fileName
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Compilation failed");
      }

      const updatedJob: JmFile = data.job;
      setFiles(prev => prev.map((f, i) => i === index ? { ...f, ...updatedJob } : f));
      
      // Auto selection of the newly compiled file
      if (updatedJob.nodeId && updatedJob.nodeIdName) {
        handleSelectFileForReview(updatedJob);
      }

    } catch (err: any) {
      setFiles(prev => prev.map((f, i) => i === index ? { ...f, status: "failed", error: err.message } : f));
    }
  };

  // Orchestrator loop: Compiles all sequential, one-by-one to avoid data pollution
  const handleCompileAll = async () => {
    if (files.length === 0) return;
    setIsProcessingAll(true);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.status === "compiled") {
        // Simple skip compiled option
        continue;
      }
      setCurrentProcessingIndex(i);
      await handleCompileFile(file, i);
    }

    setCurrentProcessingIndex(null);
    setIsProcessingAll(false);
  };

  // Reset metrics
  const handleResetCompiler = async () => {
    if (!window.confirm("Are you sure you want to clear current compiled track results from memory?")) return;
    try {
      await fetch("/api/reset", { method: "POST" });
      setFiles(prev => prev.map(f => ({ ...f, status: "pending", error: undefined })));
    } catch (err: any) {
      console.error(err);
    }
  };

  // Pull outputs for review
  const handleSelectFileForReview = async (file: JmFile) => {
    setSelectedFileId(file.fileId);
    setIsLoadingReviewContents(true);
    setSelectedLessonContent(null);
    setSelectedComponentContent(null);

    const lessonRel = `output/lessons/lesson_${file.nodeId}.md`;
    const componentRel = `output/components/${file.nodeIdName}Artifact.tsx`;

    try {
      const [lessonRes, componentRes] = await Promise.all([
        fetch(`/api/output-file?relativePath=${encodeURIComponent(lessonRel)}`),
        fetch(`/api/output-file?relativePath=${encodeURIComponent(componentRel)}`)
      ]);

      if (lessonRes.ok) {
        const data = await lessonRes.json();
        setSelectedLessonContent(data.content);
      }
      if (componentRes.ok) {
        const data = await componentRes.json();
        setSelectedComponentContent(data.content);
      }
    } catch (err: any) {
      console.error("Failed downloading output review file:", err);
    } finally {
      setIsLoadingReviewContents(false);
    }
  };

  // Clipboard copies
  const copyToClipboard = (text: string, type: "lesson" | "component") => {
    navigator.clipboard.writeText(text);
    if (type === "lesson") {
      setCopiedLesson(true);
      setTimeout(() => setCopiedLesson(false), 2000);
    } else {
      setCopiedComponent(true);
      setTimeout(() => setCopiedComponent(false), 2000);
    }
  };

  const selectedFileObject = files.find(f => f.fileId === selectedFileId);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans flex flex-col selection:bg-indigo-500/30 selection:text-indigo-200">
      
      {/* Top Navigation Bar */}
      <nav className="bg-slate-900 border-b border-slate-800 px-6 py-4 flex items-center justify-between sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="bg-gradient-to-tr from-indigo-600 to-violet-500 p-2.5 rounded-xl shadow-lg shadow-indigo-900/40">
            <Cpu className="h-6 w-6 text-white animate-pulse" />
          </div>
          <div>
            <span className="text-xl font-bold tracking-tight bg-gradient-to-r from-white via-slate-100 to-indigo-300 bg-clip-text text-transparent">
              ACE Module Compiler
            </span>
            <span className="ml-2 px-2 py-0.5 text-[10px] uppercase font-mono tracking-wider bg-indigo-950 border border-indigo-700/50 rounded-full text-indigo-300">
              Workspace Core v1.2
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <a
            href="https://ai.studio/build"
            target="_blank"
            rel="noreferrer"
            className="text-xs text-slate-400 hover:text-slate-200 transition-colors hidden sm:block"
          >
            Google AI Studio
          </a>
          {user && (
            <div className="flex items-center gap-3 bg-slate-800/60 pl-3 pr-1.5 py-1.5 rounded-full border border-slate-700/50">
              <div className="flex flex-col items-end">
                <span className="text-xs font-semibold text-slate-200">{user.displayName || "Authorized Node"}</span>
                <span className="text-[9px] text-slate-500 font-mono tracking-tight">{user.email}</span>
              </div>
              <button
                id="logout_btn"
                onClick={handleLogout}
                title="Disconnect Google Drive Auth"
                className="p-1 px-2 hover:bg-red-950/40 hover:text-red-400 text-slate-400 rounded-full transition-colors flex items-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="text-[10px] font-medium font-mono">Sign Out</span>
              </button>
            </div>
          )}
        </div>
      </nav>

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 flex flex-col gap-6">

        {/* Auth Guard Barrier */}
        {needsAuth ? (
          <div className="flex-1 flex flex-col items-center justify-center py-20">
            <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl relative overflow-hidden text-center">
              <div className="absolute top-0 inset-x-0 h-1.5 bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500" />
              <div className="mx-auto bg-indigo-950/50 p-4 rounded-full w-16 h-16 flex items-center justify-center border border-indigo-500/20 mb-6">
                <FolderOpen className="h-8 w-8 text-indigo-400" />
              </div>
              <h2 className="text-2xl font-bold tracking-tight text-white mb-2">Connect Google Workspace</h2>
              <p className="text-slate-400 text-sm mb-8 leading-relaxed">
                ACE Module Compiler stores raw documentation in Google Drive folders. 
                Log in to securely query, download, and index "JM-" files entirely in-memory.
              </p>

              <button
                id="gsi_auth_btn"
                onClick={handleLogin}
                disabled={isLoggingIn}
                className="w-full flex items-center justify-center gap-3 bg-white hover:bg-slate-100 text-slate-900 font-semibold py-3 px-4 rounded-xl transition duration-150 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed group"
              >
                {isLoggingIn ? (
                  <Loader2 className="h-5 w-5 animate-spin text-slate-900" />
                ) : (
                  <svg className="h-5 w-5" viewBox="0 0 24 24">
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    ></path>
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    ></path>
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    ></path>
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    ></path>
                  </svg>
                )}
                <span>Sign In with Google</span>
                <ArrowRight className="h-4 w-4 ml-1 opacity-0 group-hover:opacity-100 transition-opacity" />
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Top Dashboard Controls */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              
              {/* Scan Configurations Panel */}
              <div className="bg-slate-900 border border-slate-800/80 rounded-2xl p-6 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-2 mb-4">
                    <FolderSearch className="h-5 w-5 text-indigo-400" />
                    <h3 className="font-bold text-slate-200">Google Drive Configuration</h3>
                  </div>
                  <p className="text-xs text-slate-400 mb-4 leading-relaxed">
                    Specify the folder in Google Drive. ACE searches for files starting with <code className="text-indigo-300 font-mono">JM-</code>.
                  </p>
                  
                  <div className="space-y-3 mb-4">
                    <div>
                      <label className="block text-[10px] uppercase font-mono tracking-wider text-slate-500 mb-1.5">Target Folder Name</label>
                      <input
                        type="text"
                        value={folderName}
                        onChange={(e) => setFolderName(e.target.value)}
                        placeholder="e.g. BB Open"
                        className="w-full bg-slate-950 border border-slate-800 hover:border-slate-700 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 rounded-lg py-2 px-3 text-sm text-slate-200 placeholder-slate-600 outline-none transition"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    id="scan_folder_btn"
                    onClick={handleScanFolder}
                    disabled={isScanning}
                    className="flex-1 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-950 disabled:text-indigo-400 disabled:cursor-not-allowed text-stone-100 font-medium py-2 rounded-lg transition text-sm flex items-center justify-center gap-2"
                  >
                    {isScanning ? (
                      <Loader2 className="h-4 w-4 animate-spin text-white" />
                    ) : (
                      <FolderSearch className="h-4 w-4" />
                    )}
                    <span>{isScanning ? "Scanning..." : "Scan & Index Folder"}</span>
                  </button>
                </div>
              </div>

              {/* Real-time Tracking Panel */}
              <div className="bg-slate-900 border border-slate-800/80 rounded-2xl p-6 flex flex-col justify-between lg:col-span-2">
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-5 w-5 text-amber-400" />
                      <h3 className="font-bold text-slate-200">Executive Compiler Metrics</h3>
                    </div>
                    {files.length > 0 && (
                      <button
                        onClick={handleResetCompiler}
                        className="text-xs text-slate-500 hover:text-slate-300 transition-colors flex items-center gap-1 font-mono"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Reset Track</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-4 gap-4 mb-4">
                    <div className="bg-slate-950 p-4 border border-slate-800/40 rounded-xl relative overflow-hidden group">
                      <span className="text-[10px] uppercase font-mono tracking-wider text-slate-500 block mb-1">Index Files</span>
                      <span className="text-3xl font-extrabold text-white font-mono">{files.length}</span>
                      <div className="absolute right-3 bottom-3 text-slate-800 opacity-20"><Database className="h-8 w-8" /></div>
                    </div>
                    <div className="bg-slate-950 p-4 border border-slate-800/40 rounded-xl relative overflow-hidden">
                      <span className="text-[10px] uppercase font-mono tracking-wider text-slate-500 block mb-1">Processing</span>
                      <span className="text-3xl font-extrabold text-indigo-400 font-mono">{stats.processing}</span>
                      <div className="absolute right-3 bottom-3 text-indigo-950 opacity-20"><Loader2 className="h-8 w-8 animate-spin" /></div>
                    </div>
                    <div className="bg-slate-950 p-4 border border-slate-800/40 rounded-xl relative overflow-hidden">
                      <span className="text-[10px] uppercase font-mono tracking-wider text-slate-500 block mb-1">Compiled</span>
                      <span className="text-3xl font-extrabold text-teal-400 font-mono">{stats.compiled}</span>
                      <div className="absolute right-3 bottom-3 text-teal-950 opacity-20"><CheckCircle2 className="h-8 w-8" /></div>
                    </div>
                    <div className="bg-slate-950 p-4 border border-slate-800/40 rounded-xl relative overflow-hidden">
                      <span className="text-[10px] uppercase font-mono tracking-wider text-slate-500 block mb-1">Failed</span>
                      <span className="text-3xl font-extrabold text-rose-500 font-mono">{stats.failed}</span>
                      <div className="absolute right-3 bottom-3 text-rose-950 opacity-20"><XCircle className="h-8 w-8" /></div>
                    </div>
                  </div>
                </div>

                <div className="flex gap-3 justify-end">
                  <span className="text-xs text-slate-400 block self-center">
                    {isProcessingAll && currentProcessingIndex !== null && (
                      <span className="font-mono text-indigo-400 flex items-center gap-1.5">
                        <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
                        Compiling item ({currentProcessingIndex + 1}/{files.length}): "{files[currentProcessingIndex]?.fileName}"
                      </span>
                    )}
                  </span>
                  {files.length > 0 && (
                    <button
                      id="compile_all_btn"
                      onClick={handleCompileAll}
                      disabled={isProcessingAll || isScanning}
                      className="bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white font-semibold py-2 px-6 rounded-lg text-sm transition flex items-center gap-2"
                    >
                      {isProcessingAll ? <Loader2 className="h-4 w-4 animate-spin text-white" /> : <Play className="h-4 w-4" />}
                      <span>{isProcessingAll ? "Processing Queue..." : "Run Sequential Batch compilation"}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Main Workspace Workflows Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

              {/* Source Files List Panel */}
              <div className="bg-slate-900 border border-slate-800/80 rounded-2xl p-6 flex flex-col h-[480px]">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-indigo-400" />
                    <h3 className="font-bold text-slate-200">Batch Processing Console</h3>
                  </div>
                  <span className="text-xs text-slate-500 font-mono px-2 py-0.5 bg-slate-950 rounded border border-slate-800">
                    {files.length} Modules
                  </span>
                </div>

                {files.length === 0 ? (
                  <div className="flex-1 border-2 border-dashed border-slate-800/60 rounded-xl flex flex-col items-center justify-center p-8 text-center text-slate-600">
                    <Database className="h-8 w-8 mb-2 opacity-50" />
                    <p className="text-sm font-semibold mb-1">No scanned source files</p>
                    <p className="text-xs leading-relaxed">Ensure Google Drive has research documents prefixed with JM- in the targeted folder.</p>
                  </div>
                ) : (
                  <div className="flex-1 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                    {files.map((file, i) => {
                      const isSelected = selectedFileId === file.fileId;
                      return (
                        <div
                          key={file.fileId}
                          className={`p-3 rounded-xl border text-left transition relative overflow-hidden flex flex-col justify-between gap-2 group ${
                            isSelected
                              ? "bg-slate-800 border-indigo-500/80 shadow-md shadow-indigo-950/40"
                              : "bg-slate-950/60 hover:bg-slate-950/90 border-slate-800"
                          }`}
                        >
                          <div className="flex justify-between items-start gap-2">
                            <div className="font-medium text-xs break-all text-slate-200 truncate pr-4" title={file.fileName}>
                              {file.fileName}
                            </div>
                            
                            <div className="flex items-center gap-1.5 shrink-0">
                              {file.status === "compiled" && (
                                <span className="flex items-center gap-0.5 text-[10px] bg-teal-950 text-teal-300 font-mono px-1.5 py-0.5 rounded border border-teal-800">
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  <span>Compiled</span>
                                </span>
                              )}
                              {file.status === "processing" && (
                                <span className="flex items-center gap-1 text-[10px] bg-indigo-950 text-indigo-300 font-mono px-1.5 py-0.5 rounded border border-indigo-800 animate-pulse">
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                  <span>Compiling</span>
                                </span>
                              )}
                              {file.status === "failed" && (
                                <span className="flex items-center gap-0.5 text-[10px] bg-red-950 text-red-300 font-mono px-1.5 py-0.5 rounded border border-red-800">
                                  <XCircle className="h-2.5 w-2.5" />
                                  <span>Failed</span>
                                </span>
                              )}
                              {file.status === "pending" && (
                                <span className="text-[10px] bg-slate-800 text-slate-400 font-mono px-1.5 py-0.5 rounded border border-slate-700">
                                  Pending
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex justify-between items-center mt-1 text-[10px] text-slate-500 font-mono">
                            <span>{file.size ? `${(file.size / 1024).toFixed(1)} KB` : "N/A"}</span>
                            <span>{file.duration ? `${(file.duration / 1000).toFixed(1)}s` : ""}</span>
                          </div>

                          {file.error && (
                            <div className="text-[9px] text-red-400 bg-red-950/20 px-2 py-1 border border-red-900/50 rounded-md font-mono line-clamp-2">
                              {file.error}
                            </div>
                          )}

                          <div className="flex justify-between gap-2 mt-1">
                            <button
                              onClick={() => handleCompileFile(file, i)}
                              disabled={isProcessingAll || file.status === "processing"}
                              className="text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-indigo-300 px-3 py-1.5 rounded-lg border border-slate-700 flex items-center gap-1 transition"
                            >
                              <Play className="h-3 w-3" />
                              <span>{file.status === "compiled" ? "Re-Compile" : "Compile"}</span>
                            </button>

                            {file.status === "compiled" && (
                              <button
                                onClick={() => handleSelectFileForReview(file)}
                                className={`text-[11px] font-semibold px-3 py-1.5 rounded-lg border flex items-center gap-1 transition ${
                                  isSelected 
                                    ? "bg-indigo-600 text-white border-indigo-500" 
                                    : "bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border-slate-700"
                                }`}
                              >
                                <Eye className="h-3 w-3" />
                                <span>Inspect</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Server Log Streaming Panel */}
              <div className="bg-slate-900 border border-slate-800/80 rounded-2xl p-6 flex flex-col h-[480px] lg:col-span-2">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Terminal className="h-4 w-4 text-indigo-400" />
                    <h3 className="font-bold text-slate-200">Cognitive Orchestration Logs</h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="flex h-2 w-2 relative">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-teal-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-teal-500"></span>
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">Auto-Tracking Live Stream</span>
                  </div>
                </div>

                <div className="flex-1 bg-slate-950 border border-slate-800 rounded-xl p-4 overflow-y-auto font-mono text-[11.5px] leading-relaxed space-y-2 console-log custom-scrollbar text-slate-300">
                  {logs.length === 0 ? (
                    <div className="text-slate-600 italic text-center py-20">
                      ACE Compiler Log daemon active. Index or run compiler to start tracking execution.
                    </div>
                  ) : (
                    logs.map((log, index) => {
                      let color = "text-slate-300";
                      let prefix = "[INFO]";
                      if (log.level === "error") {
                        color = "text-red-400 bg-red-950/10 px-1 border-l-2 border-red-500";
                        prefix = "[FAIL]";
                      } else if (log.level === "warn") {
                        color = "text-amber-400 bg-amber-950/10 px-1 border-l-2 border-amber-500";
                        prefix = "[WARN]";
                      }
                      return (
                        <div key={index} className={`flex items-start gap-2 ${color}`}>
                          <span className="text-slate-500 shrink-0 text-[10px]">
                            {new Date(log.timestamp).toLocaleTimeString([], { hour12: false })}
                          </span>
                          <span className="font-bold shrink-0">{prefix}</span>
                          <span className="break-words">{log.message}</span>
                        </div>
                      );
                    })
                  )}
                  <div ref={logEndRef} />
                </div>
              </div>

            </div>

            {/* Side-by-Side Live Review Window */}
            {selectedFileId && selectedFileObject ? (
              <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl flex flex-col">
                
                {/* Header Information */}
                <div className="bg-slate-900 border-b border-indigo-950/50 p-5 px-6 flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs uppercase tracking-wider font-semibold font-mono text-indigo-400">Live Review Window</span>
                      <span className="h-1.5 w-1.5 rounded-full bg-slate-600" />
                      <span className="text-xs text-slate-400 font-mono">Module inspect: {selectedFileObject.fileName}</span>
                    </div>
                    <h2 className="text-xl font-bold tracking-tight text-white mt-1">
                      {selectedFileObject.canonicalTitle || "Rendering Output Artifacts..."}
                    </h2>
                  </div>

                  <div className="flex items-center gap-3 bg-slate-950/80 p-1.5 px-3 rounded-lg border border-slate-800">
                    <span className="text-[10px] uppercase font-mono tracking-wider text-slate-500">Auto Filewriter outputs:</span>
                    <span className="text-[10.5px] text-teal-400 font-mono">
                      lesson_{selectedFileObject.nodeId}.md
                    </span>
                    <span className="text-slate-700">|</span>
                    <span className="text-[10.5px] text-indigo-400 font-mono">
                      {selectedFileObject.nodeIdName}Artifact.tsx
                    </span>
                  </div>
                </div>

                {/* Main side-by-side review window split */}
                <div className="grid grid-cols-1 lg:grid-cols-2 border-t border-slate-800 h-[650px] overflow-hidden min-h-[500px]">
                  
                  {/* LEFT SIDE: Markdown Lesson Output */}
                  <div className="border-r border-slate-850 flex flex-col h-full bg-slate-950/30 overflow-hidden">
                    <div className="bg-slate-900 border-b border-slate-800/80 px-5 py-3 flex items-center justify-between shrink-0">
                      <div className="flex items-center gap-2 text-indigo-400">
                        <BookOpen className="h-4 w-4" />
                        <span className="text-xs font-semibold uppercase tracking-wider">markdown lesson (.md)</span>
                      </div>
                      
                      {selectedLessonContent && (
                        <button
                          onClick={() => copyToClipboard(selectedLessonContent, "lesson")}
                          className="text-xs text-slate-400 hover:text-white bg-slate-900 hover:bg-slate-800/80 px-2.5 py-1 rounded-md border border-slate-750 transition flex items-center gap-1.5"
                        >
                          {copiedLesson ? <Check className="h-3.5 w-3.5 text-teal-400" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>{copiedLesson ? "Copied!" : "Copy Markdown"}</span>
                        </button>
                      )}
                    </div>

                    <div className="flex-1 p-6 overflow-y-auto custom-scrollbar prose prose-invert max-w-none text-slate-300">
                      {isLoadingReviewContents ? (
                        <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-500">
                          <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
                          <span className="text-xs font-mono">Reading compiled markdown on-disk...</span>
                        </div>
                      ) : selectedLessonContent ? (
                        <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-300 select-text">
                          {selectedLessonContent}
                        </pre>
                      ) : (
                        <div className="flex items-center justify-center h-full text-slate-600 font-mono text-xs">
                          Markdown preview unavailable or empty.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* RIGHT SIDE: React TSX Source Code Output */}
                  <div className="flex flex-col h-full bg-slate-950/70 overflow-hidden">
                    <div className="bg-slate-900 border-b border-slate-800/80 px-5 py-3 flex items-center justify-between shrink-0">
                      <div className="flex items-center gap-2 text-teal-400">
                        <FileCode className="h-4 w-4" />
                        <span className="text-xs font-semibold uppercase tracking-wider">Interactive TSX Component (.tsx)</span>
                      </div>
                      
                      {selectedComponentContent && (
                        <button
                          onClick={() => copyToClipboard(selectedComponentContent, "component")}
                          className="text-xs text-slate-400 hover:text-white bg-slate-900 hover:bg-slate-800/80 px-2.5 py-1 rounded-md border border-slate-750 transition flex items-center gap-1.5"
                        >
                          {copiedComponent ? <Check className="h-3.5 w-3.5 text-teal-400" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>{copiedComponent ? "Copied!" : "Copy Component Code"}</span>
                        </button>
                      )}
                    </div>

                    <div className="flex-1 p-6 overflow-y-auto custom-scrollbar font-mono text-[11.5px] bg-[#020617] text-indigo-200">
                      {isLoadingReviewContents ? (
                        <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-500">
                          <Loader2 className="h-6 w-6 animate-spin text-teal-400" />
                          <span className="text-xs font-mono">Loading full react artifact body...</span>
                        </div>
                      ) : selectedComponentContent ? (
                        <pre className="whitespace-pre overflow-x-auto text-emerald-300/95 leading-relaxed select-text select-all">
                          {selectedComponentContent}
                        </pre>
                      ) : (
                        <div className="flex items-center justify-center h-full text-slate-600 font-mono text-xs">
                          TSX Artifact unavailable or empty.
                        </div>
                      )}
                    </div>
                  </div>

                </div>

              </div>
            ) : null}

          </>
        )}

      </main>

      {/* Workspace Footer Context */}
      <footer className="bg-slate-900 border-t border-slate-850 px-6 py-4 mt-12 bg-slate-900/60 shrink-0 text-slate-500 text-xs">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-center gap-3">
          <div className="flex items-center gap-1">
            <span className="font-bold text-slate-400">ACE Module Compiler Workspace</span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span>Local Repo: ./output/lessons/ &amp; ./output/components/</span>
            <span>•</span>
            <span className="text-slate-400">Node Status Online</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
