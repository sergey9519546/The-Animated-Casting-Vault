import { NextResponse } from "next/server"
import { promises as fs } from "fs"
import path from "path"
import { prisma } from "@/lib/db"

export const dynamic = "force-dynamic"

type Manifest = {
  files?: Array<{ parts?: string[] }>
}

async function readShardManifest() {
  try {
    const raw = await fs.readFile(
      path.join(process.cwd(), "data-shards", "manifest.json"),
      "utf8",
    )
    const manifest = JSON.parse(raw) as Manifest
    const files = manifest.files ?? []
    return {
      targets: files.length,
      shards: files.reduce((n, f) => n + (f.parts?.length ?? 0), 0),
    }
  } catch {
    return { targets: 0, shards: 0 }
  }
}

export async function GET() {
  try {
    const [characters, withImage, episodes, tropes, projects, latest, pending] =
      await Promise.all([
        prisma.character.count(),
        prisma.character.count({ where: { hasImage: true } }),
        prisma.episode.count(),
        prisma.trope.count(),
        prisma.project.count(),
        prisma.character.findFirst({
          orderBy: { updatedAt: "desc" },
          select: { updatedAt: true },
        }),
        readShardManifest(),
      ])
    return NextResponse.json({
      characters,
      withImage,
      episodes,
      tropes,
      projects,
      lastMutation: latest?.updatedAt ?? null,
      recovery: {
        // 29 payload targets / 219 gzip+base64 shards listed in
        // data-shards/manifest.json, still awaiting reassembly from the
        // stranded session; 1,573 portraits were slated for avatar-shards/.
        dataTargets: pending.targets,
        dataShards: pending.shards,
        avatarShards: 1573,
        appSourcePending: true,
      },
    })
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}
