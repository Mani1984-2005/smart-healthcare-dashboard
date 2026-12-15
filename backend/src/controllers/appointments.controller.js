import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as appointmentsService from '../services/appointments.service.js';

function actorFromRequest(req) {
  return {
    id: req.user?.id || null,
    patientId: req.user?.patientId ?? req.user?.patient_id ?? null,
    tenantId: req.hospitalId || req.user?.hospital_id || req.user?.tenantId || appointmentsService.DEFAULT_TENANT_ID,
    hospitalId: req.hospitalId || req.user?.hospital_id || null,
    roles: req.roles || [],
  };
}

export const listDoctors = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const doctors = await appointmentsService.listDoctors({
    tenantId: actor.tenantId,
    specialty: req.query.specialty,
    name: req.query.name,
  });
  res.json({ success: true, data: doctors });
});

export const listSpecialties = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const specialties = await appointmentsService.listSpecialties({ tenantId: actor.tenantId });
  res.json({ success: true, data: specialties });
});

export const checkAvailability = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const available = await appointmentsService.checkAvailability({
    tenantId: actor.tenantId,
    specialty: req.query.specialty,
    doctorId: req.query.doctorId,
    date: req.query.date,
  });
  res.json({ success: true, data: available });
});

export const bookAppointment = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const staff = appointmentsService.isStaffActor(actor);
  const requestedPatientId = req.body?.patientId;
  if (!staff) {
    if (actor.patientId === null || actor.patientId === undefined || String(actor.patientId).trim() === '') {
      throw new AppError('Forbidden: verified patient identity is required.', 403, 'FORBIDDEN');
    }
    if (
      requestedPatientId !== undefined &&
      requestedPatientId !== null &&
      String(requestedPatientId).trim() !== '' &&
      String(requestedPatientId).trim() !== String(actor.patientId).trim()
    ) {
      throw new AppError("Forbidden: patients cannot book appointments for another patient.", 403, 'FORBIDDEN');
    }
  }

  const effectivePatientId = staff ? (requestedPatientId || actor.patientId) : actor.patientId;
  const idempotencyKey = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null;

  const result = await appointmentsService.bookAppointment({
    tenantId: actor.tenantId,
    patientId: effectivePatientId,
    doctorId: req.body?.doctorId,
    doctorName: req.body?.doctorName,
    specialty: req.body?.specialty,
    date: req.body?.date,
    time: req.body?.time,
    reason: req.body?.reason,
    idempotencyKey,
    actorUserId: actor.id,
  });

  await recordAudit({
    action: 'APPOINTMENT_BOOKED',
    details: { appointmentId: result.appointment.id, idempotentReplay: result.idempotentReplay },
    ...auditContextFromRequest(req),
  });

  res.status(result.idempotentReplay ? 200 : 201).json({
    success: true,
    idempotentReplay: result.idempotentReplay,
    data: result.appointment,
  });
});

export const listAppointments = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const data = await appointmentsService.listAppointments({
    tenantId: actor.tenantId,
    patientId: req.query.patientId,
    actor,
  });
  res.json({ success: true, data });
});

export const getAppointment = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const data = await appointmentsService.listAppointments({
    tenantId: actor.tenantId,
    appointmentId: req.params.id,
    actor,
  });
  res.json({ success: true, data });
});

export const cancelAppointment = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const rawReason = req.body?.reason ?? req.query?.reason;
  const reason = rawReason ? String(rawReason).trim().slice(0, 500) : null;
  const data = await appointmentsService.cancelAppointment({
    tenantId: actor.tenantId,
    appointmentId: req.params.id,
    reason,
    actor,
  });
  await recordAudit({
    action: 'APPOINTMENT_CANCELLED',
    details: { appointmentId: data.id, ...(reason ? { reason } : {}) },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, cancelled: true, data });
});

export const rescheduleAppointment = asyncHandler(async (req, res) => {
  const actor = actorFromRequest(req);
  const data = await appointmentsService.rescheduleAppointment({
    tenantId: actor.tenantId,
    appointmentId: req.params.id,
    date: req.body?.date,
    time: req.body?.time,
    actor,
  });
  await recordAudit({
    action: 'APPOINTMENT_RESCHEDULED',
    details: { appointmentId: data.id },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data });
});
