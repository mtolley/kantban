import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";
import { connect, migrateToLatest } from "../db/connect.ts";

let container: StartedPostgreSqlContainer | undefined;

/** Starts one Postgres for the whole run and migrates a template database that each test copies. */
export async function setup(project: TestProject): Promise<void> {
  if (process.env.KANTBAN_TEST_DATABASE === "embedded") return project.provide("postgresUrl", "");
  container = await new PostgreSqlContainer("postgres:18").withDatabase("kantban_template").start();
  const template = connect(container.getConnectionUri());
  await migrateToLatest(template);
  await template.destroy();
  const url = new URL(container.getConnectionUri());
  project.provide("postgresUrl", url.toString());
}

export async function teardown(): Promise<void> {
  await container?.stop();
}

declare module "vitest" {
  export interface ProvidedContext {
    postgresUrl: string;
  }
}
