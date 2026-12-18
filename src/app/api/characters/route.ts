import { NextRequest, NextResponse } from "next/server"
import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/db"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams
    const q = sp.get("q")?.trim() || undefined
    const tier = sp.get("tier") || undefined
    const alignment = sp.get("alignment") || undefined
    const franchise = sp.get("franchise") || undefined
    const page = Math.max(1, Number(sp.get("page") ?? 1) || 1)
    const pageSize = Math.min(120, Math.max(1, Number(sp.get("pageSize") ?? 60) || 60))

    const where: Prisma.CharacterWhereInput = {}
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { searchText: { contains: q.toLowerCase() } },
      ]
    }
    if (tier) where.tier = tier
    if (alignment) where.alignment = alignment
    if (franchise) where.franchise = franchise

    const [total, items] = await Promise.all([
      prisma.character.count({ where }),
      prisma.character.findMany({
        where,
        orderBy: [{ hasImage: "desc" }, { fanScore: "desc" }, { name: "asc" }],
        select: {
          slug: true,
          name: true,
          franchise: true,
          tier: true,
          alignment: true,
          roleType: true,
          imagePath: true,
          btvaImage: true,
          hasImage: true,
          fanScore: true,
          showCount: true,
        },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])

    return NextResponse.json({ total, page, pageSize, items })
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}
