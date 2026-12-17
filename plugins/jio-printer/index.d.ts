export interface PairedPrinter {
  id: string;
  name: string;
}

export interface PickPrinterResult extends PairedPrinter {}

export interface ClassicPrintOptions {
  deviceId: string;
  payloadBase64: string;
  finalFeedBase64?: string;
  chunkSize?: number;
  delayMs?: number;
}

export interface ClassicPrintResult {
  transport: 'bluetooth-classic';
  deviceId: string;
  deviceName: string;
  bytesSent: number;
  chunksSent: number;
}

export interface JioPrinterPlugin {
  getPairedDevices(): Promise<{ devices: PairedPrinter[] }>;
  pickPairedPrinter(): Promise<PickPrinterResult>;
  printClassic(options: ClassicPrintOptions): Promise<ClassicPrintResult>;
}

export declare const JioPrinter: JioPrinterPlugin;
