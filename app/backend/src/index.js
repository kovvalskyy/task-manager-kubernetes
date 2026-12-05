const http = require("http");
const { Pool } = require("pg");

const port = 8080;
const version = process.env.APP_VERSION || "2.0.0";
const variant = process.env.APP_VARIANT || "local";

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  connectionTimeoutMillis: 1000,
});

pool.on("error", (error) => {
  console.error("PostgreSQL connection error:", error.message);
});

async function initDb() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('task-manager:tasks:schema'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        done BOOLEAN NOT NULL DEFAULT false,
        priority TEXT NOT NULL DEFAULT 'medium'
      )
    `);
    await client.query("COMMIT");
  } catch (error) {
    // Closing the connection rolls back any unfinished schema transaction.
    client.release(true);
    throw error;
  }
  client.release();
}

function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  if (!chunks.length) return {};

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/live") {
      return send(res, 200, { status: "ok" });
    }

    if (req.method === "GET" && req.url === "/health") {
      try {
        await pool.query("SELECT 1");
        return send(res, 200, { status: "ok", database: "connected", version, variant });
      } catch (err) {
        return send(res, 503, { status: "error", database: "disconnected", version, variant });
      }
    }

    if (req.method === "GET" && req.url === "/tasks") {
      const result = await pool.query("SELECT id, title, done, priority FROM tasks ORDER BY id");
      return send(res, 200, result.rows);
    }

    if (req.method === "POST" && req.url === "/tasks") {
      const body = await readBody(req);
      if (!body) return send(res, 400, { error: "Expected a JSON object" });
      const priority = ["low", "medium", "high"].includes(body.priority) ? body.priority : "medium";
      const result = await pool.query(
        "INSERT INTO tasks (title, priority) VALUES ($1, $2) RETURNING id, title, done, priority",
        [body.title || "task", priority]
      );
      return send(res, 201, result.rows[0]);
    }

    const match = req.url.match(/^\/tasks\/(\d+)$/);

    if (req.method === "PATCH" && match) {
      const body = await readBody(req);
      if (!body) return send(res, 400, { error: "Expected a JSON object" });
      if (typeof body.done !== "boolean") {
        return send(res, 400, { error: "Field 'done' must be a boolean" });
      }
      const result = await pool.query(
        "UPDATE tasks SET done = $1 WHERE id = $2 RETURNING id, title, done, priority",
        [body.done, Number(match[1])]
      );
      return result.rowCount ? send(res, 200, result.rows[0]) : send(res, 404, { error: "not found" });
    }

    if (req.method === "DELETE" && match) {
      await pool.query("DELETE FROM tasks WHERE id = $1", [Number(match[1])]);
      return send(res, 204, {});
    }

    send(res, 404, { error: "not found" });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
});

initDb().then(() => {
  server.listen(port, () => console.log(`listening on ${port}`));
}).catch(err => {
  console.error(err);
  process.exit(1);
});
