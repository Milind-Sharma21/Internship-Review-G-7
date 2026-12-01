import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { getDatabaseHealth } from "./db/databaseClient.js";
import { errorHandler, notFoundHandler } from "./middlewares/error.middleware.js";
import tenantRouter from "./routes/tenant.routes.js";
import userRouter from "./routes/user.routes.js";

const app = express();

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || true,
    credentials: true,
  })
);

app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: true, limit: "16kb" }));
app.use(express.static("public"));
app.use(cookieParser());

app.get("/api/health", async (_req, res) => {
  const db = await getDatabaseHealth();
  res.status(200).json({
    status: "ok",
    ...db,
  });
});

app.use("/api/v1/users", userRouter);
app.use("/api/v1/tenants", tenantRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };
