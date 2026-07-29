import * as fs from "fs";
import * as path from "path";
import type {
  Reply,
  ReviewComment,
  ReviewSession,
  ReviewScope,
  AgentInbox,
} from "./models";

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

export function addReply(
  session: ReviewSession,
  commentId: string,
  reply: Reply,
): ReviewSession {
  return {
    ...session,
    comments: session.comments.map((c) =>
      c.id === commentId ? { ...c, replies: [...(c.replies ?? []), reply] } : c,
    ),
  };
}

export function resolveComment(
  session: ReviewSession,
  commentId: string,
  resolved: boolean,
): ReviewSession {
  return {
    ...session,
    comments: session.comments.map((c) =>
      c.id === commentId ? { ...c, resolved } : c,
    ),
  };
}

export function toggleFileViewed(
  session: ReviewSession,
  filePath: string,
): ReviewSession {
  const viewed = session.viewedFiles ?? [];
  const isViewed = viewed.includes(filePath);
  return {
    ...session,
    viewedFiles: isViewed
      ? viewed.filter((f) => f !== filePath)
      : [...viewed, filePath],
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

export function loadSession(filePath: string): ReviewSession | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidSession(parsed)) {
      return null;
    }
    // Normalize: old sessions may lack replies[] on comments
    const session = parsed as ReviewSession;
    return {
      ...session,
      viewedFiles: session.viewedFiles ?? [],
      fileStatuses: session.fileStatuses ?? {},
      comments: session.comments.map((c) => ({
        ...c,
        replies: c.replies ?? [],
        resolved: c.resolved ?? false,
      })),
    };
  } catch {
    return null;
  }
}

export function saveSession(session: ReviewSession, filePath: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(session, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

export function clearSession(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* fine */
  }
}

// ─── Agent inbox ──────────────────────────────────────────────────────────────

export function loadAgentInbox(filePath: string): AgentInbox | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidInbox(parsed)) {
      return null;
    }
    return parsed as AgentInbox;
  } catch {
    return null;
  }
}

export function deleteAgentInbox(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* fine */
  }
}

/**
 * Merges agent inbox replies into a session.
 * Returns the updated session.
 */
export function mergeAgentReplies(
  session: ReviewSession,
  inbox: AgentInbox,
): ReviewSession {
  let updated = session;
  for (const r of inbox.replies) {
    const reply: Reply = {
      author: "Agent",
      text: r.text,
      createdAt: Date.now(),
    };
    updated = addReply(updated, r.commentId, reply);
  }
  return updated;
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

function isValidInbox(v: unknown): v is AgentInbox {
  if (typeof v !== "object" || v === null) {
    return false;
  }
  const obj = v as Record<string, unknown>;
  return Array.isArray(obj["replies"]);
}
