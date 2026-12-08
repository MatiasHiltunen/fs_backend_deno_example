import type { UserListOptions } from "./pagination.ts";

export interface Task {
  id: string;
  title: string;
  content: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface NewTask {
  title: string;
  content: string | null;
  createdBy: string;
}

export interface TaskPatch {
  title?: string;
  content?: string | null;
}

export interface TaskStore {
  listTasks(options: UserListOptions): Promise<readonly Task[]>;
  findTaskById(id: string): Promise<Task | null>;
  createTask(input: NewTask): Promise<Task>;
  updateTask(id: string, patch: TaskPatch): Promise<Task | null>;
  deleteTask(id: string): Promise<boolean>;
}
