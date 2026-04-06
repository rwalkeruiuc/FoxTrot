import { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, requireSubscription } from "../plugins/auth";
import { addToArena, removeFromArena, getArenaUserIds } from "../lib/redis";
import { io } from "../index";

// Region proximity map — lower distance = closer
const REGION_DISTANCE: Record<string, Record<string, number>> = {
  "US-East":      { "US-East": 0, "US-Central": 1, "US-West": 2, "Latin America": 2, "Europe": 3, "Japan": 4, "Oceania": 4, "Other": 5 },
  "US-Central":   { "US-Central": 0, "US-East": 1, "US-West": 1, "Latin America": 2, "Europe": 3, "Japan": 3, "Oceania": 3, "Other": 5 },
  "US-West":      { "US-West": 0, "US-Central": 1, "US-East": 2, "Japan": 2, "Oceania": 2, "Latin America": 3, "Europe": 4, "Other": 5 },
  "Europe":       { "Europe": 0, "US-East": 3, "US-Central": 3, "US-West": 4, "Latin America": 4, "Japan": 4, "Oceania": 5, "Other": 5 },
  "Japan":        { "Japan": 0, "Oceania": 2, "US-West": 2, "US-Central": 3, "US-East": 4, "Europe": 4, "Latin America": 5, "Other": 5 },
  "Oceania":      { "Oceania": 0, "Japan": 2, "US-West": 2, "US-Central": 3, "US-East": 4, "Europe": 5, "Latin America": 5, "Other": 5 },
  "Latin America":{ "Latin America": 0, "US-East": 2, "US-Central": 2, "US-West": 3, "Europe": 4, "Japan": 5, "Oceania": 5, "Other": 5 },
  "Other":        { "Other": 0, "US-East": 5, "US-Central": 5, "US-West": 5, "Europe": 5, "Japan": 5, "Oceania": 5, "Latin America": 5 },
};

function regionDistance(a?: string | null, b?: string | null): number {
  if (!a || !b) return 3;
  return REGION_DISTANCE[a]?.[b] ?? 3;
}

const joinSchema = z.object({
  format: z.enum(["BO3", "BO5", "FT5", "ENDLESS"]),
  ranked: z.boolean().default(true),
  character: z.string().max(30).optional(),
  region: z.enum(["US-East", "US-Central", "US-West", "Europe", "Japan", "Oceania", "Latin America", "Other"]).optional(),
  note: z.string().max(100).optional(),
});

export async function arenaRoutes(app: FastifyInstance) {
  // GET /api/arena — list all available players, sorted by region proximity
  app.get("/", { preHandler: [requireAuth] }, async (request) => {
    const userId = (request.user as { id: string }).id;
    const myRegion = (request.query as { region?: string }).region;

    const activeIds = await getArenaUserIds();
    if (activeIds.length === 0) return [];

    const entries = await prisma.arenaEntry.findMany({
      where: { userId: { in: activeIds } },
      include: {
        user: {
          select: { id: true, username: true, connectCode: true, subscriptionStatus: true },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    // Sort by region distance (own entry first, then closest region)
    return entries.sort((a, b) => {
      if (a.userId === userId) return -1;
      if (b.userId === userId) return 1;
      const distA = regionDistance(myRegion, a.region);
      const distB = regionDistance(myRegion, b.region);
      return distA - distB;
    });
  });

  // POST /api/arena/join — requires subscription
  app.post("/join", { preHandler: [requireSubscription] }, async (request, reply) => {
    const userId = (request.user as { id: string }).id;
    const body = joinSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: body.error.flatten() });
    }

    const entry = await prisma.arenaEntry.upsert({
      where: { userId },
      create: { userId, ...body.data },
      update: body.data,
      include: {
        user: { select: { id: true, username: true, connectCode: true } },
      },
    });

    await addToArena(userId);
    io.emit("arena:join", entry);
    return entry;
  });

  // DELETE /api/arena/leave
  app.delete("/leave", { preHandler: [requireAuth] }, async (request) => {
    const userId = (request.user as { id: string }).id;
    await prisma.arenaEntry.deleteMany({ where: { userId } });
    await removeFromArena(userId);
    io.emit("arena:leave", { userId });
    return { success: true };
  });
}
