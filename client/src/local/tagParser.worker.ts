import { parseAudioMetadataFromBuffer, type ParsedLocalMetadata } from './tagParser';

export interface WorkerParseRequest {
  id: number;
  buffer: ArrayBuffer;
  filename: string;
}

export interface WorkerParseResponse {
  id: number;
  meta: ParsedLocalMetadata;
}

self.onmessage = (e: MessageEvent<WorkerParseRequest>) => {
  const { id, buffer, filename } = e.data;
  const meta = parseAudioMetadataFromBuffer(buffer, filename);
  const transfer: Transferable[] = [];
  if (meta.artworkBytes) {
    transfer.push(meta.artworkBytes.buffer);
  }
  (self as unknown as { postMessage: (msg: WorkerParseResponse, transfer?: Transferable[]) => void }).postMessage(
    { id, meta },
    transfer,
  );
};
