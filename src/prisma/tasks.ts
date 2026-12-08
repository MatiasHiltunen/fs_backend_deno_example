import type { NewTask, Task, TaskPatch, TaskStore } from "../tasks.ts";
import type { UserListOptions } from "../pagination.ts";
import { db } from "./db.ts";

function toTask(
  row: Omit<Task, "createdAt" | "updatedAt"> & {
    createdAt: Date;
    updatedAt: Date;
  },
): Task {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listTasks(
  { limit, offset }: UserListOptions,
): Promise<Task[]> {
  const rows = await db.orm.public.Task.orderBy((task) => task.id.asc())
    .limit(limit).offset(offset).all();
  return rows.map(toTask);
}

export async function findTaskById(id: string): Promise<Task | null> {
  const row = await db.orm.public.Task.where({ id }).first();
  return row ? toTask(row) : null;
}

export async function createTask(input: NewTask): Promise<Task> {
  return toTask(await db.orm.public.Task.create(input));
}

export async function updateTask(
  id: string,
  patch: TaskPatch,
): Promise<Task | null> {
  const row = await db.orm.public.Task.where({ id }).update(patch);
  return row ? toTask(row) : null;
}

export async function deleteTask(id: string): Promise<boolean> {
  return await db.orm.public.Task.where({ id }).delete() !== null;
}

export const taskStore: TaskStore = {
  listTasks,
  findTaskById,
  createTask,
  updateTask,
  deleteTask,
};
