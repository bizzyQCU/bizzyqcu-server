import { Request, Response, NextFunction } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { Prisma } from "../config/db";
import { AppError } from "../utils/AppError";

type BodyParserError = Error & { type?: string; status?: number; statusCode?: number };

export const errorHandler = (
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
) => {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      message: err.message,
    });
  }

  if (err instanceof ZodError) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors: err.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  if (err instanceof multer.MulterError) {
    let message = "File upload error.";
    if (err.code === "LIMIT_FILE_SIZE") {
      message = "File exceeds maximum permitted size (5MB).";
    } else if (err.code === "LIMIT_FILE_COUNT") {
      message = "Exceeded maximum number of files allowed in one request (5 files).";
    } else if (err.code === "LIMIT_UNEXPECTED_FILE") {
      message = `Unexpected upload field: '${err.field}'.`;
    }

    return res.status(400).json({
      success: false,
      message,
    });
  }

  // express.json() / body-parser errors (oversized or malformed request bodies)
  const bodyErr = err as BodyParserError;
  if (bodyErr.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      message: "Request is too large. Please use fewer or smaller images (max 5MB each).",
    });
  }
  if (bodyErr.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Malformed JSON request body.",
    });
  }

  // Known Prisma request errors should not surface as generic 500s
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "A record with the same unique value already exists.",
      });
    }
    if (err.code === "P2003") {
      return res.status(400).json({
        success: false,
        message: "A referenced record (e.g. category or store) does not exist.",
      });
    }
    if (err.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "The requested record was not found.",
      });
    }
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    return res.status(400).json({
      success: false,
      message: "Invalid data submitted.",
    });
  }

  console.error("[UNHANDLED ERROR]:", err);
  return res.status(500).json({
    success: false,
    message: "Internal server error",
  });
};
