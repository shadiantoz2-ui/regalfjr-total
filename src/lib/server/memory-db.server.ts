import type { AssistantConversationSummary, AssistantNoteItem } from "@/lib/assistant-helpers";

export type MemoryStaffAccount = {
  id: string;
  name: string;
  username: string;
  email?: string | null;
  firebaseUid?: string | null;
  passwordHash: string;
  passwordSalt: string;
  role: string;
  isPrimaryAdmin: boolean;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MemoryStudent = {
  id: string;
  fullName: string;
  normalizedName: string;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MemoryAttendance = {
  id: string;
  studentId: string;
  studentName: string;
  attendedOn: string;
  recordedById: string;
  recordedByName: string;
  recordedByUsername: string;
  createdAt: string;
};

export type MemoryAppSetting = {
  key: string;
  value: string;
  updatedAt: string;
  updatedById: string | null;
};

export type MemoryAssistantMessage = {
  id: string;
  conversationId: string;
  userId: string;
  role: string;
  textContent: string;
  partsJson: string;
  position: number;
  createdAt: string;
};

export type MemoryAssistantConversation = AssistantConversationSummary & {
  userId: string;
};

export type MemoryAssistantToolLog = {
  id: string;
  conversationId: string | null;
  userId: string;
  toolName: string;
  inputJson: string;
  status: string;
  durationMs: number;
  createdAt: string;
};

export type MemoryAssistantNote = AssistantNoteItem & {
  userId: string;
};

export type MemoryStore = {
  staffAccounts: Map<string, MemoryStaffAccount>;
  students: Map<string, MemoryStudent>;
  attendance: Map<string, MemoryAttendance>;
  appSettings: Map<string, MemoryAppSetting>;
  systemConfig: Map<string, string>;
  assistantChats: Map<string, { userId: string; messages: string; updatedAt: string }>;
  assistantConversations: Map<string, MemoryAssistantConversation>;
  assistantMessages: Map<string, MemoryAssistantMessage[]>;
  assistantToolLogs: MemoryAssistantToolLog[];
  assistantNotes: Map<string, MemoryAssistantNote>;
};

declare global {
  var _rijalMemoryStore: MemoryStore | undefined;
}

export function getMemoryStore(): MemoryStore {
  if (!global._rijalMemoryStore) {
    global._rijalMemoryStore = {
      staffAccounts: new Map(),
      students: new Map(),
      attendance: new Map(),
      appSettings: new Map(),
      systemConfig: new Map(),
      assistantChats: new Map(),
      assistantConversations: new Map(),
      assistantMessages: new Map(),
      assistantToolLogs: [],
      assistantNotes: new Map(),
    };
  }
  return global._rijalMemoryStore;
}
