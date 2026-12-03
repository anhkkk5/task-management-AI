import mongoose, { Schema, Types } from "mongoose";

export interface IAiKbDoc extends mongoose.Document {
  userId: Types.ObjectId;
  title: string;
  module: "tasks" | "calendar" | "teams" | "notifications" | "chat-and-profile" | "system";
  route: string;
  content: string;
  isGlobal: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const aiKbDocSchema = new Schema<IAiKbDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    module: {
      type: String,
      enum: ["tasks", "calendar", "teams", "notifications", "chat-and-profile", "system"],
      default: "system",
    },
    route: { type: String, default: "/guide", trim: true, maxlength: 80 },
    content: { type: String, required: true, trim: true, maxlength: 15000 },
    isGlobal: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

aiKbDocSchema.index({ userId: 1, updatedAt: -1 });

export const AiKbDoc =
  (mongoose.models.AiKbDoc as mongoose.Model<IAiKbDoc>) ||
  mongoose.model<IAiKbDoc>("AiKbDoc", aiKbDocSchema, "ai_kb_docs");
