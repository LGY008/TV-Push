/// <reference types="vite/client" />

declare global {
  interface Device {
    serial: string;
    state: string;
    model: string;
    product: string;
  }

  interface DeviceInfo {
    serial: string;
    'ro.product.model': string;
    'ro.product.brand': string;
    'ro.product.manufacturer': string;
    'ro.build.version.release': string;
    'ro.build.version.sdk': string;
    'ro.serialno': string;
    resolution: string;
    density: string;
  }

  interface ScannedDevice {
    ip: string;
    port: number;
    target: string;
    name: string;
    model: string;
    brand: string;
    androidVersion: string;
    connected: boolean;
  }

  interface ActionResult {
    ok: boolean;
    message: string;
    code?: number;
    target?: string;
    remoteDir?: string;
    verified?: boolean;
    mediaPublished?: boolean;
    remotePath?: string;
    remoteListing?: string;
    timedOut?: boolean;
    hint?: string;
    value?: string;
    method?: string;
    package?: string;
  }

  interface RemoteListing {
    ok: boolean;
    dir: string;
    listing: string;
  }

  interface BatchItemResult extends ActionResult {
    file: string;
    name: string;
  }

  interface BatchResult {
    ok: boolean;
    results: BatchItemResult[];
    successCount: number;
    failCount: number;
    total: number;
    remoteDir: string;
    mediaPublished?: boolean;
  }

  interface BatchProgress {
    index: number;
    total: number;
    fileName: string;
    percent: number;
    phase: string;
    ok?: boolean;
  }

  interface TvAPI {
    connect(ip: string, port: number): Promise<ActionResult>;
    disconnect(target?: string): Promise<ActionResult>;
    devices(): Promise<{ devices: Device[]; raw: string }>;
    scan(port?: number): Promise<{ ok: boolean; devices: ScannedDevice[]; prefixes: string[]; error?: string }>;
    deviceInfo(serial: string): Promise<DeviceInfo>;
    install(serial: string, apkPath: string): Promise<ActionResult>;
    push(serial: string, localPath: string, remoteDir: string): Promise<ActionResult>;
    pushMany(serial: string, localPaths: string[], remoteDir: string): Promise<BatchResult>;
    listRemote(serial: string, remoteDir: string): Promise<RemoteListing>;
    fixInstall(serial: string): Promise<ActionResult>;
    startServer(): Promise<ActionResult>;
    selectApk(): Promise<string | null>;
    selectFile(): Promise<string | null>;
    selectFiles(): Promise<string[]>;
    getPathForFile(file: File): string;
    openExternal(url: string): Promise<void>;
    appInfo(): Promise<{ version: string; adbPath: string; adbExists: boolean; platform: string; logPath: string }>;
    openLog(): Promise<string>;
    onLog(cb: (p: { text: string; kind: string }) => void): () => void;
    onProgress(cb: (p: { percent: number }) => void): () => void;
    onScanProgress(cb: (p: { percent: number; found: number; phase: string }) => void): () => void;
    onBatchProgress(cb: (p: BatchProgress) => void): () => void;
  }

  interface Window {
    tvAPI: TvAPI;
  }
}

export {};
