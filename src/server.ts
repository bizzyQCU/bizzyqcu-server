import express from "express";
import cors from "cors";
import { env } from "./config/env";
import { errorHandler } from "./middlewares/error.middleware";


import paymongoWebhookRoutes from "./modules/orders/paymongo.routes";


import authRoutes from "./modules/auth/auth.routes";             
import marketplaceRoutes from "./modules/marketplace/marketplace.routes"; 
import orderRoutes from "./modules/orders/orders.routes";         
import conversationRoutes from "./modules/orders/conversations.routes";
import adminRoutes from "./modules/admin/admin.routes";           
import complaintRoutes from "./modules/admin/complaints.routes"; 
import cartRoutes from "./modules/cart/cart.routes";
import uploadRoutes from "./modules/upload/upload.routes";
import organizationRoutes from "./modules/organization/organization.routes";
import refundRoutes from "./modules/refunds/refunds.routes";
import notificationRoutes from "./modules/notifications/notifications.routes";
import reviewRoutes from "./modules/reviews/reviews.routes";
import { OrdersService } from "./modules/orders/orders.service";

const app = express();

app.use(
  cors({
    origin: env.FRONTEND_URL,
    credentials: true,
  })
);


app.use(
  "/api/v1/orders/paymongo",
  paymongoWebhookRoutes
);

// Product payloads may carry several image URLs (or base64 data URIs when Cloudinary
// is not configured in local development), which easily exceed the 100kb default.
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "bizzyqcu-server",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/marketplace", marketplaceRoutes);
app.use("/api/v1/orders", orderRoutes);
app.use("/api/v1/conversations", conversationRoutes);
app.use("/api/v1/admin", adminRoutes);
app.use("/api/v1/complaints", complaintRoutes);
app.use("/api/v1/cart", cartRoutes);
app.use("/api/v1/upload", uploadRoutes);
app.use("/api/v1/organization", organizationRoutes);
app.use("/api/v1/refunds", refundRoutes);
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/reviews", reviewRoutes);

app.use(errorHandler);

const PORT = env.PORT;
app.listen(PORT, () => {
  console.log(`🚀 BizzyQCU Server running on http://localhost:${PORT}`);
});

setInterval(() => {
  OrdersService.expireStalePendingOrders().catch(() => {});
}, 5 * 60 * 1000).unref();

export default app;
