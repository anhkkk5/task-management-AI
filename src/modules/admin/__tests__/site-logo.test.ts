import express from "express";
import request from "supertest";

const mockFindOne = jest.fn();
const mockFindOneAndUpdate = jest.fn();
const mockFindOneAndDelete = jest.fn();
const mockUploadImageBuffer = jest.fn();
const mockDeleteImageAsset = jest.fn();

jest.mock("../system-setting.model", () => ({
  SystemSetting: {
    findOne: (...args: any[]) => mockFindOne(...args),
    findOneAndUpdate: (...args: any[]) => mockFindOneAndUpdate(...args),
    findOneAndDelete: (...args: any[]) => mockFindOneAndDelete(...args),
  },
}));

jest.mock("../../../services/cloudinary.service", () => ({
  uploadImageBuffer: (...args: any[]) => mockUploadImageBuffer(...args),
  deleteImageAsset: (...args: any[]) => mockDeleteImageAsset(...args),
}));

jest.mock("../../../middleware/auth.middleware", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const role = req.headers["x-test-role"];
    if (!role) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    req.user = { userId: "507f1f77bcf86cd799439011", role };
    next();
  },
}));

jest.mock("../../../middleware/admin.middleware", () => ({
  adminMiddleware: (req: any, res: any, next: any) => {
    if (req.user?.role !== "admin") {
      res.status(403).json({ message: "Forbidden: Admin only" });
      return;
    }
    next();
  },
}));

import adminRouter from "../admin.routes";

describe("Admin Site Logo API (Cloudinary)", () => {
  let app: express.Express;

  beforeEach(() => {
    jest.clearAllMocks();
    app = express();
    app.use(express.json());
    app.use("/admin", adminRouter);
  });

  it("GET /admin/site-logo is public and returns default /logo.svg when unset", async () => {
    mockFindOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });

    const res = await request(app).get("/admin/site-logo");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      logoUrl: "/logo.svg",
      isCustom: false,
    });
  });

  it("GET /admin/site-logo returns custom Cloudinary URL when configured", async () => {
    mockFindOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        key: "site_logo",
        value: {
          url: "https://res.cloudinary.com/demo/image/upload/v1/taskmind-brand/site_logo_1.png",
          publicId: "taskmind-brand/site_logo_1",
          updatedAt: "2026-12-04T06:00:00.000Z",
        },
      }),
    });

    const res = await request(app).get("/admin/site-logo");
    expect(res.status).toBe(200);
    expect(res.body.isCustom).toBe(true);
    expect(res.body.logoUrl).toContain("res.cloudinary.com");
  });

  it("POST /admin/site-logo rejects non-admin users with 403", async () => {
    const res = await request(app)
      .post("/admin/site-logo")
      .set("x-test-role", "user")
      .attach("logo", Buffer.from([137, 80, 78, 71]), {
        filename: "logo.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(403);
    expect(mockUploadImageBuffer).not.toHaveBeenCalled();
  });

  it("POST /admin/site-logo rejects invalid file MIME type with 400", async () => {
    const res = await request(app)
      .post("/admin/site-logo")
      .set("x-test-role", "admin")
      .attach("logo", Buffer.from("hello world"), {
        filename: "not-an-image.txt",
        contentType: "text/plain",
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Định dạng ảnh không hỗ trợ");
    expect(mockUploadImageBuffer).not.toHaveBeenCalled();
  });

  it("POST /admin/site-logo uploads PNG to Cloudinary and cleans up previous logo", async () => {
    mockFindOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        key: "site_logo",
        value: {
          url: "https://res.cloudinary.com/demo/old.png",
          publicId: "taskmind-brand/old_logo",
        },
      }),
    });
    mockUploadImageBuffer.mockResolvedValue({
      url: "https://res.cloudinary.com/demo/image/upload/v2/taskmind-brand/site_logo_new.png",
      publicId: "taskmind-brand/site_logo_new",
    });
    mockFindOneAndUpdate.mockResolvedValue({});
    mockDeleteImageAsset.mockResolvedValue(undefined);

    const res = await request(app)
      .post("/admin/site-logo")
      .set("x-test-role", "admin")
      .attach("logo", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), {
        filename: "new-logo.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.isCustom).toBe(true);
    expect(res.body.logoUrl).toContain("site_logo_new.png");
    expect(mockUploadImageBuffer).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({ folder: "taskmind-brand" }),
    );
    expect(mockDeleteImageAsset).toHaveBeenCalledWith("taskmind-brand/old_logo");
  });

  it("DELETE /admin/site-logo resets logo to default and deletes Cloudinary asset", async () => {
    mockFindOneAndDelete.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        key: "site_logo",
        value: {
          url: "https://res.cloudinary.com/demo/logo.png",
          publicId: "taskmind-brand/site_logo_to_delete",
        },
      }),
    });
    mockDeleteImageAsset.mockResolvedValue(undefined);

    const res = await request(app)
      .delete("/admin/site-logo")
      .set("x-test-role", "admin");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      logoUrl: "/logo.svg",
      isCustom: false,
    });
    expect(mockDeleteImageAsset).toHaveBeenCalledWith(
      "taskmind-brand/site_logo_to_delete",
    );
  });
});
