import { PrismaClient } from "@prisma/client"

/**
 * Prisma singleton — recovery shell edition. The schema resolves the SQLite
 * url from DATABASE_URL; the absolute-path fallback keeps the client working
 * regardless of the process CWD (dev server, API routes, scripts).
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

const databaseUrl = process.env.DATABASE_URL ?? "file:/home/z/my-project/db/custom.db"

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasourceUrl: databaseUrl,
    log: ["error", "warn"],
  })

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma
