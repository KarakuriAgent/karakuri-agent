import type { ModelMessage } from 'ai';

export interface SessionData {
  schemaVersion: 1;
  sessionId: string;
  messages: ModelMessage[];
  summary: string | null;
  /** 最後に要約を適用した時刻（ISO）。定時要約の重複防止に使う。旧ファイルには無い */
  summarizedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface PruneRepetitiveToolCallsResult {
  session: SessionData;
  prunedCount: number;
  prunedToolCallIds: string[];
}

export interface ISessionManager {
  loadSession(sessionId: string): Promise<SessionData>;
  saveSession(session: SessionData): Promise<void>;
  addMessages(sessionId: string, messages: ModelMessage[]): Promise<SessionData>;
  needsSummarization(session: SessionData, additionalTokens: number): boolean;
  applySummary(sessionId: string, summary: string, keepRecentTurns: number): Promise<SessionData>;
  pruneRepetitiveToolCalls(sessionId: string): Promise<PruneRepetitiveToolCallsResult>;
}
