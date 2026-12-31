import { NextResponse } from "next/server";

export async function GET() {
  // 2026-12-31: diagnostic mode — expose the DB connectivity state so cloud
  // deployment issues are debuggable from outside (the /api route is the one
  // endpoint that works even when Prisma fails at module-load time)
  const diag: Record<string, unknown> = {
    message: "Hello, world!",
    dbUrl: process.env.DATABASE_URL || null,
    dataDir: process.env.DATA_DIR || null,
    pwd: process.cwd(),
  };
  try {
    const fs = await import("fs");
    const path = await import("path");
    const dbPath = process.env.DATABASE_URL?.replace("file:", "") || "";
    diag.dbExists = dbPath ? fs.existsSync(dbPath) : false;
    diag.dbSize = dbPath && fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
    if (dbPath && fs.existsSync(dbPath)) {
      const { PrismaClient } = await import("@prisma/client");
      const db = new PrismaClient();
      const count = await db.character.count();
      diag.dbCount = count;
      await db.$disconnect();
      diag.dbStatus = "OK";
    } else {
      diag.dbStatus = "DB FILE NOT FOUND";
    }
  } catch (e: unknown) {
    diag.dbStatus = "ERROR";
    diag.dbError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    if (e instanceof Error && e.stack) diag.dbStack = e.stack.split("\n").slice(0, 6).join("\n");
  }
  return NextResponse.json(diag);
}