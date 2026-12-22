import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { RulesConfig } from "./src/rules_config.ts";
import { getCatalogPayload, runMatch, runTournament } from "./src/runner.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DIST_DIR = path.join(__dirname, "web_dist");

function collectSourceFiles(): Array<{ path: string; content: string }> {
  const results: Array<{ path: string; content: string }> = [];
  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (
        entry.name === "node_modules" ||
        entry.name === "web_dist" ||
        entry.name.startsWith(".")
      ) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (
        entry.name.endsWith(".ts") ||
        entry.name.endsWith(".md") ||
        entry.name.endsWith(".html") ||
        entry.name === "package.json"
      ) {
        const rel = path.relative(__dirname, fullPath).replace(/\\/g, "/");
        results.push({
          path: rel,
          content: fs.readFileSync(fullPath, "utf-8"),
        });
      }
    }
  };
  walk(__dirname);
  return results;
}

async function buildArchiveBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  for (const file of collectSourceFiles()) {
    zip.file(file.path, file.content);
  }
  if (fs.existsSync(DIST_DIR)) {
    const walkDist = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkDist(full);
        } else {
          const rel = path.relative(DIST_DIR, full).replace(/\\/g, "/");
          zip.file(`web_dist/${rel}`, fs.readFileSync(full));
        }
      }
    };
    walkDist(DIST_DIR);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/ship_card_blank.html", (_req, res) => {
  res.sendFile(path.join(__dirname, "ship_card_blank.html"));
});

app.get("/ship_card_brig.html", (_req, res) => {
  res.sendFile(path.join(__dirname, "ship_card_brig.html"));
});

app.get("/api/catalog", (_req, res) => {
  res.json(getCatalogPayload());
});

app.get("/api/python-files", (_req, res) => {
  res.json({ files: collectSourceFiles() });
});

app.get("/api/download-python", async (_req, res) => {
  try {
    const buf = await buildArchiveBuffer();
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="fleetsim_lab.zip"',
    );
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post("/api/simulate", (req, res) => {
  try {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<
      string,
      unknown
    >;
    const mode = body.mode === "replay" ? "replay" : "tournament";
    const rules = RulesConfig.fromDict(
      (body.rules as Record<string, unknown>) ?? {},
    );
    const p1Bot = String(body.p1_bot ?? "lookahead");
    const p2Bot = String(body.p2_bot ?? "aggressive");
    const p1Fleet = Array.isArray(body.p1_fleet)
      ? (body.p1_fleet as string[])
      : null;
    const p2Fleet = Array.isArray(body.p2_fleet)
      ? (body.p2_fleet as string[])
      : null;
    const seed = Number.isFinite(Number(body.seed))
      ? Math.trunc(Number(body.seed))
      : 1000;

    if (mode === "replay") {
      const result = runMatch({
        p1_bot_id: p1Bot,
        p2_bot_id: p2Bot,
        p1_fleet_ids: p1Fleet,
        p2_fleet_ids: p2Fleet,
        rules,
        seed,
        record_events: true,
      });
      res.json(result);
    } else {
      const rawGames = Number(body.num_games ?? 100);
      const numGames = Math.max(
        1,
        Math.min(1000, Number.isFinite(rawGames) ? Math.trunc(rawGames) : 100),
      );
      const mirrorSides =
        body.mirror_sides === undefined ? true : Boolean(body.mirror_sides);
      const result = runTournament({
        p1_bot_id: p1Bot,
        p2_bot_id: p2Bot,
        p1_fleet_ids: p1Fleet,
        p2_fleet_ids: p2Fleet,
        rules,
        num_games: numGames,
        base_seed: seed,
        mirror_sides: mirrorSides,
      });
      res.json(result);
    }
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

if (fs.existsSync(path.join(DIST_DIR, "index.html"))) {
  app.use(express.static(DIST_DIR));
  app.use((_req, res) => {
    res.sendFile(path.join(DIST_DIR, "index.html"));
  });
} else {
  app.use((_req, res) => {
    res.status(404).json({
      error: "Веб-интерфейс (web_dist) не найден.",
    });
  });
}

app.listen(PORT, HOST, () => {
  console.log(`FleetSim Lab server listening on http://${HOST}:${PORT}`);
});
