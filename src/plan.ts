export type PlanStatus = "in_progress" | "blocked" | "completed" | "cancelled";
export type TaskStatus = "todo" | "in_progress" | "blocked" | "done";

export interface TaskView {
  id: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  note?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface PlanView {
  planId: string;
  title: string;
  description?: string | null;
  chatTitle: string;
  project: string;
  repository: string;
  status: PlanStatus;
  updatedAt: string;
  lastUpdate?: string | null;
  tasks: TaskView[];
  completedTasks: number;
  totalTasks: number;
  blockedTasks: number;
  progressPercent: number;
  timedCompletedTasks: number;
  estimatedRemainingMs?: number | null;
}

export interface PlanReadError {
  fileName: string;
  message: string;
}

export interface DashboardData {
  dataDirectory: string;
  directoryExists: boolean;
  refreshedAtMs: number;
  plans: PlanView[];
  errors: PlanReadError[];
  completedPlans: number;
  inProgressPlans: number;
  blockedPlans: number;
}

export interface DashboardResponse {
  version: string;
  refreshedAtMs: number;
  data?: DashboardData;
}
