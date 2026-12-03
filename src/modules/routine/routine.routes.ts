import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import {
  getRoutines,
  createRoutine,
  updateRoutine,
  deleteRoutine,
  seedDefaultRoutines,
  clearAllRoutines,
  getRoutineTeamTasks,
  scheduleTeamTasksInRoutine,
} from "./routine.controller";

const routineRouter = Router();

routineRouter.use(authMiddleware);

routineRouter.get("/", getRoutines);
routineRouter.post("/", createRoutine);
routineRouter.post("/seed", seedDefaultRoutines);
routineRouter.get("/:id/team-tasks", getRoutineTeamTasks);
routineRouter.post("/:id/schedule-team-tasks", scheduleTeamTasksInRoutine);
routineRouter.put("/:id", updateRoutine);
routineRouter.patch("/:id", updateRoutine);
routineRouter.delete("/clear-all", clearAllRoutines);
routineRouter.delete("/:id", deleteRoutine);
routineRouter.delete("/", clearAllRoutines);

export default routineRouter;
