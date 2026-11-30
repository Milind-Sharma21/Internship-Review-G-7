import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { USER_ROLES } from "../constants.js";
import { getMasterModel } from "../db/databaseClient.js";

const userSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    username: {
      type: String,
      unique: true,
      sparse: true,
      lowercase: true,
      trim: true,
    },
    password: { type: String, required: true, minlength: 6 },
    tenantId: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    role: {
      type: String,
      enum: Object.values(USER_ROLES),
      default: USER_ROLES.COMPANY,
    },
    refreshToken: { type: String },
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date },
    passwordChangedAt: { type: Date },
  },
  { timestamps: true }
);

userSchema.pre("save", async function hashPasswordIfChanged(next) {
  if (!this.isModified("password")) return next();
  this.password = await bcrypt.hash(this.password, 10);
  this.passwordChangedAt = new Date();
  return next();
});

userSchema.methods.isPasswordCorrect = async function isPasswordCorrect(candidate) {
  return bcrypt.compare(candidate, this.password);
};

userSchema.methods.generateAccessToken = function generateAccessToken() {
  const secret = process.env.ACCESS_TOKEN_SECRET;
  if (!secret) throw new Error("Missing environment variable: ACCESS_TOKEN_SECRET");
  return jwt.sign(
    {
      _id: this._id.toString(),
      email: this.email,
      tenantId: this.tenantId,
      role: this.role,
    },
    secret,
    { expiresIn: process.env.ACCESS_TOKEN_EXPIRY || "15m" }
  );
};

userSchema.methods.generateRefreshToken = function generateRefreshToken() {
  const secret = process.env.REFRESH_TOKEN_SECRET;
  if (!secret) throw new Error("Missing environment variable: REFRESH_TOKEN_SECRET");
  return jwt.sign(
    {
      _id: this._id.toString(),
      tenantId: this.tenantId,
    },
    secret,
    { expiresIn: process.env.REFRESH_TOKEN_EXPIRY || "7d" }
  );
};

userSchema.methods.toSafeObject = function toSafeObject() {
  const obj = this.toObject();
  delete obj.password;
  delete obj.refreshToken;
  return obj;
};

export async function getUserModel() {
  return getMasterModel("User", userSchema);
}
