import { createHash, createHmac } from "node:crypto";

/** AWS Signature Version 4 for S3-compatible endpoints (no SDK): header signing and query-string presigning. */
export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

const hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string): Buffer => createHmac("sha256", key).update(data).digest();

export const EMPTY_PAYLOAD_HASH = hex("");
export const sha256Hex = hex;

/** RFC 3986 encoding as AWS wants it: only A-Z a-z 0-9 - _ . ~ stay; `/` stays in paths. */
export function awsEncode(value: string, keepSlash = false): string {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keepSlash ? encoded.replaceAll("%2F", "/") : encoded;
}

function amzDate(date: Date): { stamp: string; day: string } {
  const stamp = date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  return { stamp, day: stamp.slice(0, 8) };
}

function signingKey(creds: SigV4Credentials, day: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, day), creds.region), "s3"), "aws4_request");
}

function canonicalQuery(params: [string, string][]): string {
  return params
    .map(([k, v]) => [awsEncode(k), awsEncode(v)] as const)
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

function sign(creds: SigV4Credentials, stamp: string, day: string, canonicalRequest: string): string {
  const scope = `${day}/${creds.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, hex(canonicalRequest)].join("\n");
  return createHmac("sha256", signingKey(creds, day)).update(toSign).digest("hex");
}

export interface SignedRequest {
  /** Headers to send, including `authorization`, `x-amz-date` and `x-amz-content-sha256`. */
  headers: Record<string, string>;
}

/** Signs a request whose headers (other than the signature ones) are given in `headers`. All of them are signed. */
export function signRequest(input: {
  method: string;
  url: URL;
  headers?: Record<string, string>;
  payloadHash: string;
  creds: SigV4Credentials;
  date: Date;
}): SignedRequest {
  const { stamp, day } = amzDate(input.date);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = v.trim();
  headers["host"] = input.url.host;
  headers["x-amz-content-sha256"] = input.payloadHash;
  headers["x-amz-date"] = stamp;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n] ?? ""}\n`).join("");
  const signedHeaders = names.join(";");
  const canonical = [
    input.method,
    awsEncode(decodeURIComponent(input.url.pathname), true),
    canonicalQuery([...input.url.searchParams.entries()]),
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
  const signature = sign(input.creds, stamp, day, canonical);
  headers["authorization"] =
    `AWS4-HMAC-SHA256 Credential=${input.creds.accessKeyId}/${day}/${input.creds.region}/s3/aws4_request,SignedHeaders=${signedHeaders},Signature=${signature}`;
  return { headers };
}

/** A URL that grants one GET (or other method) on one object until it expires. */
export function presignUrl(input: { method: string; url: URL; creds: SigV4Credentials; date: Date; expiresSeconds: number }): string {
  const { stamp, day } = amzDate(input.date);
  const params: [string, string][] = [...input.url.searchParams.entries()];
  params.push(
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${input.creds.accessKeyId}/${day}/${input.creds.region}/s3/aws4_request`],
    ["X-Amz-Date", stamp],
    ["X-Amz-Expires", String(input.expiresSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  );
  const query = canonicalQuery(params);
  const canonical = [
    input.method,
    awsEncode(decodeURIComponent(input.url.pathname), true),
    query,
    `host:${input.url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const signature = sign(input.creds, stamp, day, canonical);
  return `${input.url.origin}${input.url.pathname}?${query}&X-Amz-Signature=${signature}`;
}
