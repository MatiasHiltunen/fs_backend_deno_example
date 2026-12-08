import {
  check,
  defineContract,
  now,
  sql,
} from "@prisma/orm-postgres/contract-builder";

/*
Example of a task with subtasks:
{
    "id": 1,
    "title": "hello world",
    "description": "",
    "done": false,
    "subtaskFor": null,
    "subtasks": [
        {
            "id": 2,
            "title": "hello world",
            "description": "",
            "done": true,
            "subtaskFor": 1,
            "subtasks": []
        },
        {
            "id": 3,
            "title": "hello world",
            "description": "",
            "done": false,
            "subtaskFor": 1,
            "subtasks": []
        }
    ]
} */

export const contract = defineContract(
  {},
  ({ field, model, rel, gen, type }) => {
    const User = model("User", {
      fields: {
        id: field.column(type.Uuid()).id().onCreate(gen.uuid(7)),
        email: field.column(type.String()).unique(),
        username: field.column(type.String()).optional(),
        name: field.column(type.String()).optional(),
        passwordHash: field.column(type.String()).optional(),
        role: field.column(type.String()).default("viewer"),
        active: field.column(type.Boolean()).default(true),
        tokenVersion: field.column(type.Int()).default(0),
        createdAt: field.column(type.DateTime()).default(now()).onCreate(
          gen.now(),
        ),
        updatedAt: field.column(type.temporal.UpdatedAt()),
      },
    }).sql(({ constraints }) => ({
      indexes: [
        constraints.index({
          expression: sql`lower(btrim("email"))`,
          unique: true,
          name: "User_email_normalized_key",
        }),
      ],
      checks: [
        check({
          name: "account_admin_has_credentials",
          expression:
            sql`NOT ("active" AND "role" = 'admin') OR "passwordHash" IS NOT NULL`,
        }),
        check({
          name: "account_allowed_role",
          expression: sql`"role" IN ('viewer', 'editor', 'admin')`,
        }),
        check({
          name: "account_nonnegative_token_version",
          expression: sql`"tokenVersion" >= 0`,
        }),
      ],
    }));

    const Task = model("Task", {
      fields: {
        id: field.column(type.Uuid()).id().onCreate(gen.uuid(7)),
        title: field.column(type.String()),
        content: field.column(type.String()).optional(),
        createdBy: field.column(type.Uuid()),
        createdAt: field.column(type.DateTime()).default(now()).onCreate(
          gen.now(),
        ),
        updatedAt: field.column(type.temporal.UpdatedAt()),
      },
    });

    return {
      models: {
        User: User.relations({
          tasks: rel.hasMany(Task, { by: "createdBy" }),
        }),
        Task: Task.relations({
          creator: rel.belongsTo(User, { from: "createdBy", to: "id" }).sql({
            fk: { onDelete: "restrict", onUpdate: "cascade", constraint: true },
          }),
        }),
      },
    };
  },
);
