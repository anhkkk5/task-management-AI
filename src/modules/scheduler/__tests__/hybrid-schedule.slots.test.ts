import {
  buildOutsideAvailabilityBusySlots,
  buildTaskSlotConstraintsForDate,
  RoutineLike,
} from "../hybrid-schedule.slots";
import { slotFinder } from "../index";

describe("Hybrid Schedule Slot Engine - Routine ↔ Multi-Team linkedTeamIds", () => {
  // Thứ 5, 03/12/2026 (dayNum = 4)
  const testDate = new Date(2026, 11, 3, 0, 0, 0, 0);
  const dateStr = "2026-12-03";

  // User chỉ đặt giờ rảnh cá nhân buổi tối 19:00 - 22:00
  const outsideAvailabilityBusySlots = buildOutsideAvailabilityBusySlots(
    testDate,
    [{ start: "19:00", end: "22:00" }],
  );

  const workRoutine: RoutineLike = {
    _id: "routine_work_1",
    title: "đi làm",
    startTime: "08:30",
    endTime: "17:00",
    daysOfWeek: [1, 2, 3, 4, 5],
    allowTaskOverlap: false,
    linkedTeamIds: ["team_company_A", "team_project_B"],
  };

  it("cho phép task nhóm gắn linkedTeamIds xếp gọn vào khung 'đi làm' ngay cả khi FreeTime chỉ mở buổi tối", () => {
    const teamTask = {
      _id: "task_team_1",
      title: "Fix API thanh toán",
      teamAssignment: { teamId: "team_company_A" },
    };

    const constraints = buildTaskSlotConstraintsForDate({
      date: testDate,
      dateStr,
      task: teamTask,
      scheduledBusySlots: [],
      outsideAvailabilityBusySlots,
      userRoutines: [workRoutine],
    });

    expect(constraints.matchedRoutineTitles).toEqual(["đi làm"]);

    const freeSlots = slotFinder.findFreeSlots({
      busySlots: constraints.primaryBusySlots,
      date: testDate,
      minDuration: 60,
      workHours: { start: 0, end: 24 },
      bufferMinutes: 0,
    });

    expect(freeSlots.length).toBeGreaterThan(0);
    // Slot tìm được phải nằm hoàn toàn bên trong 08:30 - 17:00
    expect(freeSlots[0].start.getHours()).toBe(8);
    expect(freeSlots[0].start.getMinutes()).toBe(30);
    expect(freeSlots[0].end.getHours()).toBe(17);
    expect(freeSlots[0].end.getMinutes()).toBe(0);
  });

  it("hỗ trợ nhiều nhóm gắn vào cùng một khung 'đi làm'", () => {
    const teamBTask = {
      _id: "task_team_2",
      title: "Review PR dự án B",
      teamAssignment: { teamId: "team_project_B" },
    };

    const constraints = buildTaskSlotConstraintsForDate({
      date: testDate,
      dateStr,
      task: teamBTask,
      scheduledBusySlots: [],
      outsideAvailabilityBusySlots,
      userRoutines: [workRoutine],
    });

    expect(constraints.matchedRoutineTitles).toEqual(["đi làm"]);
    const freeSlots = slotFinder.findFreeSlots({
      busySlots: constraints.primaryBusySlots,
      date: testDate,
      minDuration: 60,
      workHours: { start: 0, end: 24 },
      bufferMinutes: 0,
    });
    expect(freeSlots[0].start.getHours()).toBe(8);
    expect(freeSlots[0].start.getMinutes()).toBe(30);
  });

  it("chặn task cá nhân không được tràn vào khung 'đi làm' và đẩy sang giờ rảnh buổi tối", () => {
    const personalTask = {
      _id: "task_personal_1",
      title: "Ôn thi AWS",
    };

    const constraints = buildTaskSlotConstraintsForDate({
      date: testDate,
      dateStr,
      task: personalTask,
      scheduledBusySlots: [],
      outsideAvailabilityBusySlots,
      userRoutines: [workRoutine],
    });

    expect(constraints.matchedRoutineTitles).toEqual([]);

    const freeSlots = slotFinder.findFreeSlots({
      busySlots: constraints.primaryBusySlots,
      date: testDate,
      minDuration: 60,
      workHours: { start: 0, end: 24 },
      bufferMinutes: 0,
    });

    expect(freeSlots).toHaveLength(1);
    expect(freeSlots[0].start.getHours()).toBe(19);
    expect(freeSlots[0].end.getHours()).toBe(22);
  });

  it("chặn task thuộc nhóm KHÔNG gắn với Routine khỏi khung 'đi làm'", () => {
    const unlinkedTeamTask = {
      _id: "task_team_other",
      title: "Việc nhóm freelance khác",
      teamAssignment: { teamId: "team_freelance_C" },
    };

    const constraints = buildTaskSlotConstraintsForDate({
      date: testDate,
      dateStr,
      task: unlinkedTeamTask,
      scheduledBusySlots: [],
      outsideAvailabilityBusySlots,
      userRoutines: [workRoutine],
    });

    expect(constraints.matchedRoutineTitles).toEqual([]);
    const freeSlots = slotFinder.findFreeSlots({
      busySlots: constraints.primaryBusySlots,
      date: testDate,
      minDuration: 60,
      workHours: { start: 0, end: 24 },
    });
    expect(freeSlots[0].start.getHours()).toBe(19);
  });

  it("fallback sang giờ rảnh cá nhân nếu khung 'đi làm' đã kín toàn bộ lịch", () => {
    const teamTask = {
      _id: "task_team_urgent",
      title: "Hotfix Production",
      teamAssignment: { teamId: "team_company_A" },
    };

    const fullWorkDayBusy = [
      {
        start: new Date(2026, 11, 3, 8, 30, 0, 0),
        end: new Date(2026, 11, 3, 17, 0, 0, 0),
        taskId: "existing_meeting",
      },
    ];

    const constraints = buildTaskSlotConstraintsForDate({
      date: testDate,
      dateStr,
      task: teamTask,
      scheduledBusySlots: fullWorkDayBusy,
      outsideAvailabilityBusySlots,
      userRoutines: [workRoutine],
    });

    const primaryFree = slotFinder.findFreeSlots({
      busySlots: constraints.primaryBusySlots,
      date: testDate,
      minDuration: 60,
      workHours: { start: 0, end: 24 },
    });
    expect(primaryFree).toHaveLength(0);

    const fallbackFree = slotFinder.findFreeSlots({
      busySlots: constraints.fallbackBusySlots,
      date: testDate,
      minDuration: 60,
      workHours: { start: 0, end: 24 },
      bufferMinutes: 0,
    });
    expect(fallbackFree).toHaveLength(1);
    expect(fallbackFree[0].start.getHours()).toBe(19);
    expect(fallbackFree[0].end.getHours()).toBe(22);
  });
});
