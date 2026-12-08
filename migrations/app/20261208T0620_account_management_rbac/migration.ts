#!/usr/bin/env -S deno run -A
import type { Contract as Start } from '../../snapshots/22dcd85c38731d16e115f4f858f34b80f579a7dc5d822a1187b46fb50b08d6f9/contract';
import startContract from '../../snapshots/22dcd85c38731d16e115f4f858f34b80f579a7dc5d822a1187b46fb50b08d6f9/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/fae87a279d70d4fe7050e12d603f8cb2c90aa9e0d65bf8681d17894c71e23f33/contract';
import endContract from '../../snapshots/fae87a279d70d4fe7050e12d603f8cb2c90aa9e0d65bf8681d17894c71e23f33/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('active', 'bool', {
          notNull: true,
          default: lit(true),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('passwordHash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('role', 'text', {
          notNull: true,
          default: lit('viewer'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('tokenVersion', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'User',
        constraint: 'account_admin_has_credentials_95c20c1c',
        expression: sql`NOT ("active" AND "role" = 'admin') OR "passwordHash" IS NOT NULL`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'User',
        constraint: 'account_allowed_role_8970845a',
        expression: sql`"role" IN ('viewer', 'editor', 'admin')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'User',
        constraint: 'account_nonnegative_token_version_64ea7e14',
        expression: sql`"tokenVersion" >= 0`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'Task',
        index: 'Task_createdBy_idx_ba0f792f',
        columns: ['createdBy'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'User',
        index: 'User_email_normalized_key_b94d2c2e',
        expression: sql`lower(btrim("email"))`,
        extras: { unique: true },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Task',
        foreignKey: {
          name: 'Task_createdBy_fkey',
          columns: ['createdBy'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
