import axios from "axios";
import { env } from "./env";

export const isPayMongoConfigured = (): boolean => Boolean(env.PAYMONGO_SECRET_KEY?.trim());

export const paymongoClient = axios.create({
  baseURL: "https://api.paymongo.com",
  timeout: 15000,
  headers: {
    "Content-Type": "application/json",
  },
});

paymongoClient.interceptors.request.use((config) => {
  const secretKey = env.PAYMONGO_SECRET_KEY?.trim();
  if (secretKey) {
    config.headers.Authorization = `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`;
  }
  return config;
});
