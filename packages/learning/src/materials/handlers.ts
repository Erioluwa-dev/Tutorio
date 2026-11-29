import type { MaterialKind } from "@tutorio/core";
import type { MaterialOwner } from "@tutorio/db";
import type { MaterialView } from "./service";

export interface ReadyUpload {
  userId: string;
  owner: MaterialOwner;
  upload: MaterialView;
  chunks: readonly { id: string; position: number; text: string }[];
}

/** C-3: what a task does with an upload of certain kinds once it is ready, and before it is deleted. */
export interface MaterialKindHandler {
  kinds: readonly MaterialKind[];
  /** After the upload is stored, chunked and mapped. No transaction is open. Must not throw (the service catches and logs a code). */
  onReady(upload: ReadyUpload): Promise<void>;
  /** Before the upload row and its chunks are deleted. */
  onDelete?(input: { userId: string; uploadId: string; owner: MaterialOwner; kind: MaterialKind }): Promise<void>;
}
