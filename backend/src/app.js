import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config } from "./config.js";
import { errorHandler } from "./middleware/errorHandler.js";
import api from "./routes/api.js";
import { HttpError } from "./errors.js";

export const app = express();
app.disable("x-powered-by");
app.use((request, response, next) => {
  request.id = randomUUID();
  response.setHeader("X-Request-ID", request.id);
  next();
});
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
    return callback(new HttpError(403, "This application origin is not allowed.", "CORS_ORIGIN_DENIED"));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "X-Booking-Token"],
}));
app.use(express.json({ limit: "3mb" }));
app.use("/api", api);
app.use((_request, _response, next) => next(new HttpError(404, "API endpoint not found.", "NOT_FOUND")));
app.use(errorHandler);
