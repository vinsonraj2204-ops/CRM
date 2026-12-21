import {
  addTaskNote,
  createTask,
  getTaskEmployeeSummaries,
  listTaskNotes,
  listTasks,
  updateTask,
} from "../services/taskService.js";

export async function getTasks(request, response) {
  response.json({
    success: true,
    data: await listTasks(request.query, { user: request.auth.user }),
  });
}

export async function postTask(request, response) {
  const task = await createTask(request.body, request.auth.user);
  response.status(201).json({ success: true, data: task });
}

export async function patchTask(request, response) {
  response.json({
    success: true,
    data: await updateTask(request.params.id, request.body, request.auth.user),
  });
}

export async function getTaskEmployeeSummary(request, response) {
  response.json({
    success: true,
    data: { employees: await getTaskEmployeeSummaries(request.auth.user) },
  });
}

export async function getTaskNotes(request, response) {
  response.json({
    success: true,
    data: { notes: await listTaskNotes(request.params.id, request.auth.user) },
  });
}

export async function postTaskNote(request, response) {
  const note = await addTaskNote(
    request.params.id,
    request.body.content,
    request.auth.user,
  );
  response.status(201).json({ success: true, data: note });
}
