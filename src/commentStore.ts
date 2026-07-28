import * as fs from "fs";
import * as path from "path";
import type { ReviewComment, ReviewSession, ReviewScope } from "./models";

// ─── Pure functions (immutable, easy to test) ─────────────────────────────────

export function addComment(
  session: ReviewSession,
  comment: ReviewComment,
): ReviewSession {
  return { ...session, comments: [...session.comments, comment] };
}

export function updateComment(
  session: ReviewSession,
  id: string,
  text: string,
): ReviewSession {
  return {
    ...session,
    comments: session.comments.map((c) => (c.id === id ? { ...c, text } : c)),
  };
}

export function deleteComment(
  session: ReviewSession,
  id: string,
): ReviewSession {
  return {
    ...session,
    comments: session.comments.filter((c) => c.id !== id),
  };
}

export function createSession(scope: ReviewScope): ReviewSession {
  return {
    version: 1,
    scope,
    comments: [],
    createdAt: Date.now(),
  };
}

// ─── Persistence ──────────────────────────────────────────────────────────────

/**
 * Reads and parses a review session from disk.
 * Returns null if the file is missing, unreadable, or corrupt.
 */
export function loadSession(filePath: string): ReviewSession | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidSession(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Atomically writes a session to disk (write to .tmp, then rename).
 */
export function saveSession(session: ReviewSession, filePath: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(session, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

/**
 * Deletes the session file if it exists.
 */
export function clearSession(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // file didn't exist — fine
  }
}

// ─── Validation ───────────────────────────────────────────────────────────────

function isValidSession(v: unknown): v is ReviewSession {
  if (typeof v !== "object" || v === null) {
    return false;
  }
  const obj = v as Record<string, unknown>;
  return (
    obj["version"] === 1 &&
    typeof obj["createdAt"] === "number" &&
    Array.isArray(obj["comments"]) &&
    typeof obj["scope"] === "object" &&
    obj["scope"] !== null &&
    typeof (obj["scope"] as Record<string, unknown>)["kind"] === "string"
  );
}
