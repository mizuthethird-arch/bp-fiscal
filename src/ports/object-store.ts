export interface ObjectStore {
  /** Stores an object that downloads with the given file name. */
  put(key: string, body: Buffer, contentType: string, fileName: string): Promise<void>;
  /** A link that downloads the object and works for the given seconds. */
  signedGetUrl(key: string, seconds: number): Promise<string>;
}
