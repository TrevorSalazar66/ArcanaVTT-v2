import type { z } from 'zod';
import type { IArcanaRepository } from '../../data/interfaces';
import { assertRole } from '../../middlewares/auth_middleware';
import { AppError } from '../../middlewares/error_handler';
import type {
  adminModerateSchema,
  adminUpdateRoleSchema,
} from '../../schemas/sync_schemas';
import type { AuthenticatedUser } from '../../types/env';
import { generateId } from '../../utils/crypto_jwt';
import { buildDmChannelId } from './manage_social';

const GRAVE_PUNISHMENTS = new Set([
  'suspend_24h',
  'suspend_7d',
  'suspend_30d',
  'hardware_ban',
]);

/**
 * Painel de Governança Admin (Zero-Trust: exclusivo para `admin` e `superadmin`).
 */
export async function getAdminOverviewUseCase(
  authUser: AuthenticatedUser,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['admin', 'superadmin']);
  const [reports, metrics, users, bannedDevices] = await Promise.all([
    repo.listReports(),
    repo.listMetricsSummary(),
    repo.listUsersWithProfiles(),
    repo.listBannedDevices(),
  ]);
  return {
    ok: true,
    metrics,
    reports,
    users,
    banned_devices: bannedDevices,
    creation_keys: [] as unknown[],
  };
}

export async function updateUserRoleAdminUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof adminUpdateRoleSchema>,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['admin', 'superadmin']);

  if (input.target_user_id === 'usr_system_official') {
    throw new AppError(403, 'PROTECTED_SYSTEM_USER', 'Conta do sistema nao pode ser alterada.');
  }

  const targetUser = await repo.findUserById(input.target_user_id);
  if (!targetUser) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Usuario nao localizado.');
  }
  if (targetUser.role === 'superadmin') {
    throw new AppError(403, 'PROTECTED_SUPERADMIN', 'O cargo de Superadmin nao pode ser rebaixado.');
  }

  if (
    (input.role === 'admin' || targetUser.role === 'admin') &&
    authUser.role !== 'superadmin'
  ) {
    throw new AppError(
      403,
      'SUPERADMIN_ONLY',
      'Somente o Superadmin pode conceder ou revogar o cargo de Administrador.',
    );
  }

  await repo.updateUserRole(targetUser.id, input.role);
  return {
    ok: true,
    user_id: targetUser.id,
    role: input.role,
  };
}

/**
 * Moderação de Denúncias com Votação Colegiada de 3 Admins para punições graves (ou imediata pelo Superadmin).
 */
export async function moderateReportUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof adminModerateSchema>,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['admin', 'superadmin']);

  const report = await repo.findReportById(input.report_id);
  if (!report) {
    throw new AppError(404, 'REPORT_NOT_FOUND', 'Denuncia nao localizada.');
  }

  if (report.target_user_id) {
    if (report.target_user_id === 'usr_system_official') {
      throw new AppError(403, 'PROTECTED_SYSTEM_USER', 'Conta do sistema nao pode ser moderada.');
    }
    const targetUser = await repo.findUserById(report.target_user_id);
    if (targetUser?.role === 'superadmin') {
      throw new AppError(
        403,
        'PROTECTED_SUPERADMIN',
        'Contas Superadmin sao protegidas contra punicoes de moderacao.',
      );
    }
  }

  const isGrave = GRAVE_PUNISHMENTS.has(input.decision);
  let votes: string[] = [];
  try {
    votes = JSON.parse(report.votes_json ?? '[]') as string[];
  } catch {
    votes = [];
  }

  const voteEntry = `${authUser.userId}:${input.decision}`;
  if (isGrave && authUser.role === 'admin') {
    const filteredVotes = votes.filter((v) => !v.startsWith(`${authUser.userId}:`) && v !== authUser.userId);
    filteredVotes.push(voteEntry);
    votes = filteredVotes;

    const matchingDecisionVotes = votes.filter(
      (v) => v.endsWith(`:${input.decision}`) || !v.includes(':'),
    );
    if (matchingDecisionVotes.length < 3) {
      await repo.updateReportVotes(report.id, JSON.stringify(votes));
      return {
        ok: true,
        report_id: report.id,
        decision: input.decision,
        status: 'pending' as const,
        votes_count: matchingDecisionVotes.length,
        required_votes: 3,
        message: `Voto registrado (${matchingDecisionVotes.length}/3 Admins concordando em "${input.decision}").`,
      };
    }
  }

  if (input.decision === 'warning' && report.target_user_id) {
    await repo.createNotification({
      id: generateId('not'),
      user_id: report.target_user_id,
      category: 'sistema',
      title: 'Advertência Oficial da Moderação',
      body: input.ban_reason?.trim() || 'Voce recebeu uma advertencia formal por violacao das diretrizes.',
      action_payload_json: JSON.stringify({ report_id: report.id }),
      is_read: 0,
      created_at: new Date().toISOString(),
    });
  }

  if (input.decision === 'unpublish' && report.origin_type === 'campanha') {
    const cmp = await repo.findCampaignById(report.origin_id);
    if (cmp) {
      await repo.updateCampaign({
        ...cmp,
        visibility: 'privada',
        is_inactive_archived: 1,
      });
    }
  }

  if (
    input.decision === 'suspend_24h' ||
    input.decision === 'suspend_7d' ||
    input.decision === 'suspend_30d'
  ) {
    if (report.target_user_id) {
      const hours = input.decision === 'suspend_24h' ? 24 : input.decision === 'suspend_7d' ? 168 : 720;
      const untilIso = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
      await repo.updateUserSuspension(report.target_user_id, untilIso);
      await repo.revokeAllUserSessions(report.target_user_id);
    }
  }

  if (input.decision === 'hardware_ban') {
    let targetFingerprint = input.ban_device_fingerprint;
    if (!targetFingerprint) {
      try {
        const snap = JSON.parse(report.evidence_snapshot_json) as Record<string, unknown>;
        targetFingerprint = snap.target_device_fingerprint as string | undefined;
      } catch {
        targetFingerprint = undefined;
      }
    }
    if (!targetFingerprint && report.target_user_id) {
      const latest = await repo.findLatestDeviceByUserId(report.target_user_id);
      targetFingerprint = latest?.device_fingerprint;
    }

    if (targetFingerprint) {
      const existing = await repo.findDeviceSecurity(targetFingerprint);
      await repo.upsertDeviceSecurity({
        device_fingerprint: targetFingerprint,
        user_id: existing?.user_id ?? report.target_user_id ?? null,
        android_id_hash: existing?.android_id_hash ?? 'manual_ban',
        is_trusted: 0,
        is_hardware_banned: 1,
        ban_reason: input.ban_reason ?? 'Violacao severa das Diretrizes ArcanaVTT',
        trusted_until: null,
        last_ip: existing?.last_ip ?? null,
        updated_at: new Date().toISOString(),
      });
      const uid = existing?.user_id ?? report.target_user_id;
      if (uid) {
        await repo.revokeAllUserSessions(uid);
        await repo.revokeTrustedDevicesByUser(uid);
        await repo.updateUserStatusAndLockout(uid, 'banned', null);
      }
    }
  }

  const finalStatus = input.decision === 'dismissed' ? 'dismissed' : 'resolved';
  await repo.updateReportVotes(report.id, JSON.stringify(votes), finalStatus);

  return {
    ok: true,
    report_id: report.id,
    decision: input.decision,
    status: finalStatus,
    votes_count: votes.length,
    required_votes: isGrave ? 3 : 1,
  };
}

export async function unbanDeviceAdminUseCase(
  authUser: AuthenticatedUser,
  deviceFingerprint: string,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['admin', 'superadmin']);
  const dev = await repo.findDeviceSecurity(deviceFingerprint);
  if (!dev) throw new AppError(404, 'DEVICE_NOT_FOUND', 'Dispositivo nao localizado.');
  await repo.upsertDeviceSecurity({
    ...dev,
    is_hardware_banned: 0,
    ban_reason: null,
    updated_at: new Date().toISOString(),
  });
  return { ok: true, device_fingerprint: deviceFingerprint, unbanned: true };
}

export async function generateSystemCreationKeyUseCase(
  authUser: AuthenticatedUser,
  _assignedToUserId: string | undefined,
  _repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['admin', 'superadmin']);
  throw new AppError(
    403,
    'PAID_FEATURE_DISABLED',
    'Emissao de Keys pagas de criacao desativada. A forja de sistemas ja e gratuita para Mestres.',
  );
}

export async function auditDmsSuperadminUseCase(
  authUser: AuthenticatedUser,
  userA: string,
  userB: string,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['superadmin']);
  const channelId = buildDmChannelId(userA, userB);
  const messages = await repo.listChatMessages(channelId);
  return { ok: true, channel_id: channelId, messages };
}
