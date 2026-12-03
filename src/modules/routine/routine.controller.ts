import { Request, Response } from "express";
import { routineService } from "./routine.service";

const getUserId = (req: Request): string | null => {
  const user = (req as any).user;
  const id = user?.userId || user?._id || user?.id;
  return id ? String(id) : null;
};

export const getRoutines = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const routines = await routineService.getRoutines(userId);
    return res.status(200).json({ routines });
  } catch (err: any) {
    return res.status(500).json({ message: err.message || "Lỗi khi lấy danh sách lịch lặp lại" });
  }
};

export const createRoutine = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const {
      title,
      description,
      startTime,
      endTime,
      daysOfWeek,
      category,
      color,
      allowTaskOverlap,
      linkedTeamIds,
    } = req.body;
    if (!title || !startTime || !endTime) {
      return res.status(400).json({ message: "Tiêu đề, giờ bắt đầu và giờ kết thúc là bắt buộc" });
    }
    const routine = await routineService.createRoutine(userId, {
      title,
      description,
      startTime,
      endTime,
      daysOfWeek,
      category,
      color,
      allowTaskOverlap,
      linkedTeamIds,
    });
    return res.status(201).json({ routine, message: "Đã tạo lịch lặp lại hàng ngày thành công" });
  } catch (err: any) {
    return res.status(500).json({ message: err.message || "Lỗi khi tạo lịch lặp lại" });
  }
};

export const updateRoutine = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const id = String(req.params.id);
    const routine = await routineService.updateRoutine(userId, id, req.body);
    if (!routine) {
      return res.status(404).json({ message: "Không tìm thấy lịch lặp lại" });
    }
    return res.status(200).json({ routine, message: "Đã cập nhật lịch lặp lại thành công" });
  } catch (err: any) {
    return res.status(500).json({ message: err.message || "Lỗi khi cập nhật lịch lặp lại" });
  }
};

export const deleteRoutine = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const id = String(req.params.id);
    const success = await routineService.deleteRoutine(userId, id);
    if (!success) {
      return res.status(404).json({ message: "Không tìm thấy lịch lặp lại để xóa" });
    }
    return res.status(200).json({ success: true, message: "Đã xóa lịch lặp lại thành công" });
  } catch (err: any) {
    return res.status(500).json({ message: err.message || "Lỗi khi xóa lịch lặp lại" });
  }
};

export const seedDefaultRoutines = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const routines = await routineService.seedDefaultRoutines(userId);
    return res.status(200).json({ routines, message: "Đã nạp bộ lịch lặp lại hàng ngày mẫu thành công" });
  } catch (err: any) {
    return res.status(500).json({ message: err.message || "Lỗi khi nạp lịch lặp lại mẫu" });
  }
};

export const clearAllRoutines = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    await routineService.clearAllRoutines(userId);
    return res.status(200).json({ success: true, message: "Đã xóa toàn bộ lịch lặp lại thành công" });
  } catch (err: any) {
    return res.status(500).json({ message: err.message || "Lỗi khi xóa tất cả lịch lặp lại" });
  }
};

export const getRoutineTeamTasks = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const id = String(req.params.id);
    const rawTeamIds = typeof req.query.teamIds === "string" ? req.query.teamIds : "";
    const teamIdsOverride = rawTeamIds
      ? rawTeamIds
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const result = await routineService.getRoutineTeamTasks(
      userId,
      id,
      teamIdsOverride,
    );
    return res.status(200).json(result);
  } catch (err: any) {
    const status = err.message === "ROUTINE_NOT_FOUND" ? 404 : 500;
    return res
      .status(status)
      .json({ message: err.message || "Lỗi khi tải công việc nhóm trong khung giờ" });
  }
};

export const scheduleTeamTasksInRoutine = async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }
    const id = String(req.params.id);
    const { weekStartDate, teamIds, taskIds, breakMinutes } = req.body || {};
    const result = await routineService.scheduleTeamTasksInRoutine(userId, id, {
      weekStartDate,
      teamIds,
      taskIds,
      breakMinutes,
    });
    return res.status(200).json(result);
  } catch (err: any) {
    const status =
      err.message === "ROUTINE_NOT_FOUND"
        ? 404
        : err.message === "NO_LINKED_TEAMS"
          ? 400
          : 500;
    return res
      .status(status)
      .json({ message: err.message || "Lỗi khi sắp xếp công việc nhóm vào khung giờ" });
  }
};
