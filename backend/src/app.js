import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { getDatabaseHealth } from "./db/databaseClient.js";
import { errorHandler, notFoundHandler } from "./middlewares/error.middleware.js";
import accountRouter from "./routes/account.routes.js";
import analyticsRouter from "./routes/analytics.routes.js";
import invoiceRouter from "./routes/invoice.routes.js";
import paymentRouter from "./routes/payment.routes.js";
import securityRouter from "./routes/security.routes.js";
import tenantRouter from "./routes/tenant.routes.js";
import transactionRouter from "./routes/transaction.routes.js";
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
app.use("/api/v1/accounts", accountRouter);
app.use("/api/v1/payments", paymentRouter);
app.use("/api/v1/transactions", transactionRouter);
app.use("/api/v1/invoices", invoiceRouter);
app.use("/api/v1/analytics", analyticsRouter);
app.use("/api/v1/security", securityRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };
