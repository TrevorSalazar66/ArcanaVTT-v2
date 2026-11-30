import type { z } from 'zod';
import type { CampaignMemberRecord, CampaignRecord, IArcanaRepository } from '../../data/interfaces';
import { assertRole } from '../../middlewares/auth_middleware';
import { AppError } from '../../middlewares/error_handler';
import type {
  campaignsAcceptInviteSchema,
  campaignsApplySchema,
  campaignsCreateSchema,
  campaignsInvitePlayerSchema,
  campaignsListSchema,
  campaignsManageMemberSchema,
  campaignsUpdateSettingsSchema,
  scenesTriggerSchema,
  scenesUpsertSchema,
} from '../../schemas/sync_schemas';
import type { AuthenticatedUser, UserRole } from '../../types/env';
import { generateId } from '../../utils/crypto_jwt';
import { sanitizeText, sanitizeUrl } from '../../utils/sanitize';

const INACTIVITY_ARCHIVE_MS = 75 * 24 * 60 * 60 * 1000;

function generateQuickJoinCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => chars[b % chars.length] ?? 'A')
    .join('');
}

function parseJsonSafe(raw: string | undefined | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Remove segredos do Mestre (webhook Discord, flags internas, anotações GM e pinos ocultos)
 * antes de retornar o payload de campanha a jogadores ou visitantes.
 */
function sanitizeCampaignForViewer(
  cmp: CampaignRecord,
  viewerId: string,
  viewerRole: UserRole,
  membership?: CampaignMemberRecord | null,
  allowQuickJoinCode = false,
): CampaignRecord {
  const isOwner = cmp.owner_id === viewerId;
  const isPlatformAdmin = viewerRole === 'admin' || viewerRole === 'superadmin';
  const isActiveAssistant =
    membership?.status === 'active' && membership.table_role === 'assistente_mestre';
  const isActiveMember = isOwner || membership?.status === 'active';
  const isLeader = isOwner || isActiveAssistant || isPlatformAdmin;

  const state = parseJsonSafe(cmp.state_json);
  const safeState: Record<string, unknown> = { ...state };

  if (!isLeader) {
    delete safeState.discord_webhook_url;
    delete safeState.flags;

    if (Array.isArray(safeState.diary_entries)) {
      safeState.diary_entries = (safeState.diary_entries as Array<Record<string, unknown>>).filter(
        (entry) => {
          const scope = String(entry.scope ?? 'cronica');
          if (scope === 'pessoal') {
            return entry.author_id === viewerId;
          }
          if (scope === 'cronica') {
            return entry.visible_to_players !== false;
          }
          return false;
        },
      );
    }

    if (Array.isArray(safeState.world_maps)) {
      safeState.world_maps = (safeState.world_maps as Array<Record<string, unknown>>).map((m) => {
        if (!Array.isArray(m.pins)) return m;
        const safePins = (m.pins as Array<Record<string, unknown>>)
          .filter((pin) => pin.visible_to_players !== false)
          .map((pin) => {
            const copy = { ...pin };
            delete copy.gm_notes;
            return copy;
          });
        return { ...m, pins: safePins };
      });
    }
  }

  if (!isActiveMember && !isPlatformAdmin) {
    delete safeState.discord_voice_url;
  }

  return {
    ...cmp,
    quick_join_code:
      isActiveMember || isPlatformAdmin || allowQuickJoinCode ? cmp.quick_join_code : '',
    state_json: JSON.stringify(safeState),
  };
}

export async function listCampaignsUseCase(
  userId: string,
  input: z.infer<typeof campaignsListSchema>,
  repo: IArcanaRepository,
) {
  const [allCampaigns, memberships, requester] = await Promise.all([
    repo.listCampaigns(),
    repo.listCampaignMembershipsByUser(userId),
    repo.findUserById(userId),
  ]);

  const viewerRole: UserRole = requester?.role ?? 'jogador';
  const isPlatformAdmin = viewerRole === 'admin' || viewerRole === 'superadmin';
  const membershipMap = new Map(memberships.map((m) => [m.campaign_id, m]));
  const query = input.search?.trim().toLowerCase() ?? '';
  const nowMs = Date.now();

  const normalizedCampaigns: CampaignRecord[] = [];
  for (const cmp of allCampaigns) {
    const lastActMs = cmp.last_activity_at ? Date.parse(cmp.last_activity_at) : NaN;
    if (
      (cmp.is_inactive_archived ?? 0) === 0 &&
      Number.isFinite(lastActMs) &&
      nowMs - lastActMs > INACTIVITY_ARCHIVE_MS
    ) {
      await repo.markCampaignInactiveArchived(cmp.id);
      normalizedCampaigns.push({ ...cmp, is_inactive_archived: 1 });
    } else {
      normalizedCampaigns.push(cmp);
    }
  }

  const filtered = normalizedCampaigns
    .filter((cmp) => {
      const member = membershipMap.get(cmp.id);
      const isActiveMember = cmp.owner_id === userId || member?.status === 'active';
      const isPendingMember = member?.status === 'pending';
      const canSeeInList =
        cmp.visibility === 'publica' ||
        isActiveMember ||
        isPendingMember ||
        isPlatformAdmin;

      if (!canSeeInList) return false;

      if (query) {
        const hay = `${cmp.title} ${cmp.synopsis} ${cmp.schedule_text} ${cmp.owner_username ?? ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }

      switch (input.filter) {
        case 'mestre':
          return cmp.owner_id === userId || (member?.status === 'active' && member.table_role === 'mestre');
        case 'auxiliar':
          return member?.table_role === 'assistente_mestre' && member.status === 'active';
        case 'jogando':
          return member?.table_role === 'jogador' && member.status === 'active';
        case 'explorar':
          return cmp.visibility === 'publica' && (cmp.is_inactive_archived ?? 0) === 0;
        default:
          return true;
      }
    })
    .map((cmp) =>
      sanitizeCampaignForViewer(cmp, userId, viewerRole, membershipMap.get(cmp.id)),
    );

  return { ok: true, campaigns: filtered, memberships };
}

export async function quickJoinCampaignUseCase(
  userId: string,
  rawCode: string,
  repo: IArcanaRepository,
) {
  const normalizedCode = rawCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const campaign = await repo.findCampaignByCode(normalizedCode);
  if (!campaign) {
    throw new AppError(
      404,
      'CAMPAIGN_CODE_NOT_FOUND',
      `Nenhuma campanha encontrada para o codigo ${normalizedCode}.`,
    );
  }
  if ((campaign.is_inactive_archived ?? 0) === 1) {
    throw new AppError(
      409,
      'CAMPAIGN_ARCHIVED',
      'Esta campanha foi arquivada por inatividade (75 dias). Solicite ao Mestre reativa-la.',
    );
  }
  if (await repo.isPlayerBannedByGM(campaign.owner_id, userId)) {
    throw new AppError(
      403,
      'BANNED_BY_GM',
      'Voce foi banido pelo Mestre desta mesa e nao pode ingressar em suas campanhas.',
    );
  }

  const [existing, requester] = await Promise.all([
    repo.findCampaignMember(campaign.id, userId),
    repo.findUserById(userId),
  ]);
  const viewerRole: UserRole = requester?.role ?? 'jogador';

  if (campaign.owner_id === userId || existing?.status === 'active') {
    return {
      ok: true,
      application_status: 'active' as const,
      campaign: sanitizeCampaignForViewer(campaign, userId, viewerRole, existing, true),
    };
  }

  if (campaign.occupied_slots >= campaign.max_slots) {
    throw new AppError(409, 'CAMPAIGN_FULL', 'Esta mesa ja atingiu o limite maximo de vagas.');
  }

  const nowIso = new Date().toISOString();
  const pendingMembership: CampaignMemberRecord = {
    campaign_id: campaign.id,
    user_id: userId,
    table_role: 'jogador',
    status: 'pending',
    application_pitch: 'Candidatura via Codigo Quick Join',
    character_id: null,
    joined_at: nowIso,
  };
  await repo.upsertCampaignMember(pendingMembership);

  await repo.createNotification({
    id: generateId('not'),
    user_id: campaign.owner_id,
    category: 'mesas',
    title: 'Candidatura via Quick Join',
    body: `Um aventureiro usou o codigo rapido para solicitar entrada em "${campaign.title}".`,
    action_payload_json: JSON.stringify({
      campaign_id: campaign.id,
      campaign_code: campaign.quick_join_code,
    }),
    is_read: 0,
    created_at: nowIso,
  });

  return {
    ok: true,
    application_status: 'pending' as const,
    campaign: sanitizeCampaignForViewer(campaign, userId, viewerRole, pendingMembership, false),
  };
}

export async function createCampaignUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof campaignsCreateSchema>,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['mestre', 'admin', 'superadmin']);

  const existingSystems = await repo.listSystems();
  const hasSystem = existingSystems.some((s) => s.id === input.system_id);
  const safeSystemId = hasSystem ? input.system_id : 'sys_universal';

  const nowIso = new Date().toISOString();
  const campaignId = generateId('cmp');
  const code = generateQuickJoinCode();

  const initialState = {
    chapter: 'Sessão 0 — Preparação da Mesa',
    icon_name: input.icon_name,
    banner_preset: input.banner_preset,
    age_rating: input.age_rating,
    tags: input.tags.map((t) => t.replace(/\s+/g, '').slice(0, 24)),
    sessions_count: 0,
    notice_board: 'Bem-vindos à mesa! Aguardem as instruções iniciais do Mestre.',
    auto_approve_actions: false,
    scene_access_mode: 'free',
    xp_multiplier: 1.0,
    discord_voice_url: '',
    discord_webhook_url: '',
    channels: ['#geral-mesa', '#off-topic', '#segredos-sussurros'],
    world_clock: {
      year: 1,
      month: 1,
      month_name: 'Primeiro Ciclo',
      day: 1,
      hour: 8,
      minute: 0,
      season: 'Primavera',
      day_hours: 24,
      days_per_month: 30,
      light_hours: 12,
      months: ['Primeiro Ciclo'],
      events: [] as Array<Record<string, unknown>>,
      timeline: [] as Array<Record<string, unknown>>,
    },
    factions: [] as Array<{ id: string; name: string; reputation: number; notes: string }>,
    world_maps: [] as Array<Record<string, unknown>>,
    diary_entries: [] as Array<{
      id: string;
      scope: 'cronica' | 'pessoal' | 'segredo_gm' | 'roteiro';
      title: string;
      content: string;
      visible_to_players: boolean;
      author_id: string;
      created_at: string;
    }>,
    flags: {} as Record<string, unknown>,
  };

  const campaign = {
    id: campaignId,
    owner_id: authUser.userId,
    title: sanitizeText(input.title, 80),
    synopsis: sanitizeText(input.synopsis, 500),
    system_id: safeSystemId,
    quick_join_code: code,
    mode: input.mode,
    schedule_text: sanitizeText(input.schedule_text, 60),
    max_slots: input.max_slots,
    occupied_slots: 1,
    visibility: input.visibility,
    state_json: JSON.stringify(initialState),
    is_inactive_archived: 0,
    last_activity_at: nowIso,
    created_at: nowIso,
  };

  await repo.createCampaign(campaign, {
    campaign_id: campaignId,
    user_id: authUser.userId,
    table_role: 'mestre',
    status: 'active',
    application_pitch: null,
    character_id: null,
    joined_at: nowIso,
  });

  return { ok: true, campaign };
}

export async function lookupCampaignByCodeUseCase(
  userId: string,
  rawCode: string,
  repo: IArcanaRepository,
) {
  const normalizedCode = rawCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const campaign = await repo.findCampaignByCode(normalizedCode);
  if (!campaign) {
    throw new AppError(
      404,
      'CAMPAIGN_CODE_NOT_FOUND',
      `Nenhuma campanha encontrada para o codigo ${normalizedCode}.`,
    );
  }
  if (await repo.isPlayerBannedByGM(campaign.owner_id, userId)) {
    throw new AppError(
      403,
      'BANNED_BY_GM',
      'Acesso bloqueado: voce foi banido pelo Mestre desta campanha.',
    );
  }
  const [member, requester] = await Promise.all([
    repo.findCampaignMember(campaign.id, userId),
    repo.findUserById(userId),
  ]);
  const isMember = member?.status === 'active' || campaign.owner_id === userId;
  return {
    ok: true,
    campaign: sanitizeCampaignForViewer(campaign, userId, requester?.role ?? 'jogador', member, true),
    membership: member,
    is_member: isMember,
  };
}

export async function applyToCampaignUseCase(
  userId: string,
  input: z.infer<typeof campaignsApplySchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) {
    throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  }
  if ((campaign.is_inactive_archived ?? 0) === 1) {
    throw new AppError(
      409,
      'CAMPAIGN_ARCHIVED',
      'Esta mesa esta arquivada por inatividade (75 dias).',
    );
  }
  if (await repo.isPlayerBannedByGM(campaign.owner_id, userId)) {
    throw new AppError(
      403,
      'BANNED_BY_GM',
      'Voce esta impedido de se candidatar pois foi banido pelo Mestre desta mesa.',
    );
  }

  const existing = await repo.findCampaignMember(campaign.id, userId);
  if (existing?.status === 'active' || campaign.owner_id === userId) {
    throw new AppError(409, 'ALREADY_MEMBER', 'Voce ja faz parte desta campanha.');
  }

  const nowIso = new Date().toISOString();
  await repo.upsertCampaignMember({
    campaign_id: campaign.id,
    user_id: userId,
    table_role: 'jogador',
    status: 'pending',
    application_pitch: sanitizeText(input.pitch, 200),
    character_id: null,
    joined_at: nowIso,
  });

  await repo.createNotification({
    id: generateId('not'),
    user_id: campaign.owner_id,
    category: 'mesas',
    title: 'Nova Candidatura na Mesa',
    body: `Um aventureiro solicitou entrada em "${campaign.title}".`,
    action_payload_json: JSON.stringify({
      campaign_id: campaign.id,
      campaign_code: campaign.quick_join_code,
    }),
    is_read: 0,
    created_at: nowIso,
  });

  return {
    ok: true,
    application_status: 'pending',
    campaign_id: campaign.id,
  };
}

export async function invitePlayerToCampaignUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof campaignsInvitePlayerSchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) {
    throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  }
  const canInvite =
    campaign.owner_id === authUser.userId ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  if (!canInvite) {
    throw new AppError(403, 'FORBIDDEN_TABLE_MASTER', 'Apenas o Mestre dono da mesa pode enviar convites diretos.');
  }
  if (await repo.isPlayerBannedByGM(campaign.owner_id, input.target_user_id)) {
    throw new AppError(400, 'TARGET_BANNED', 'Desbana o jogador antes de envia-lo um convite.');
  }

  const nowIso = new Date().toISOString();
  const inviteId = generateId('inv');
  await repo.createCampaignInvite({
    id: inviteId,
    campaign_id: campaign.id,
    target_user_id: input.target_user_id,
    invited_by_user_id: authUser.userId,
    status: 'pending',
    created_at: nowIso,
  });

  await repo.createNotification({
    id: generateId('not'),
    user_id: input.target_user_id,
    category: 'mesas',
    title: `Convite Direto: ${campaign.title}`,
    body: `O Mestre convidou voce para entrar imediatamente na mesa "${campaign.title}".`,
    action_payload_json: JSON.stringify({
      invite_id: inviteId,
      campaign_id: campaign.id,
      campaign_code: campaign.quick_join_code,
    }),
    is_read: 0,
    created_at: nowIso,
  });

  return { ok: true, invite_id: inviteId };
}

export async function acceptCampaignInviteUseCase(
  userId: string,
  input: z.infer<typeof campaignsAcceptInviteSchema>,
  repo: IArcanaRepository,
) {
  const invite = await repo.findCampaignInvite(input.invite_id);
  if (!invite || invite.target_user_id !== userId) {
    throw new AppError(404, 'INVITE_NOT_FOUND', 'Convite nao localizado.');
  }
  if (invite.status !== 'pending') {
    throw new AppError(400, 'INVITE_ALREADY_PROCESSED', 'Este convite ja foi respondido.');
  }

  const campaign = await repo.findCampaignById(invite.campaign_id);
  if (!campaign) {
    throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  }

  if (!input.accept) {
    await repo.updateCampaignInviteStatus(invite.id, 'declined');
    return { ok: true, accepted: false };
  }

  if (await repo.isPlayerBannedByGM(campaign.owner_id, userId)) {
    throw new AppError(403, 'BANNED_BY_GM', 'Voce esta banido pelo Mestre desta campanha.');
  }

  const existingMember = await repo.findCampaignMember(campaign.id, userId);
  if (existingMember?.status !== 'active') {
    if (campaign.occupied_slots >= campaign.max_slots) {
      throw new AppError(409, 'CAMPAIGN_FULL', 'Esta mesa atingiu o limite de vagas.');
    }
    await repo.upsertCampaignMember({
      campaign_id: campaign.id,
      user_id: userId,
      table_role: 'jogador',
      status: 'active',
      application_pitch: 'Convite direto aceito',
      character_id: null,
      joined_at: new Date().toISOString(),
    });
    await repo.incrementCampaignOccupiedSlots(campaign.id);
  }

  await repo.updateCampaignInviteStatus(invite.id, 'accepted');
  const updated = await repo.findCampaignById(campaign.id);
  return { ok: true, accepted: true, campaign: updated ?? campaign };
}

export async function leaveCampaignUseCase(
  userId: string,
  campaignId: string,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(campaignId);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  if (campaign.owner_id === userId) {
    throw new AppError(400, 'OWNER_CANNOT_LEAVE', 'O Mestre fundador nao pode abandonar sua propria mesa.');
  }
  const existing = await repo.findCampaignMember(campaignId, userId);
  if (!existing || existing.status !== 'active') {
    return { ok: true, left: false };
  }
  await repo.upsertCampaignMember({
    ...existing,
    status: 'rejected',
    table_role: 'jogador',
  });
  await repo.decrementCampaignOccupiedSlots(campaignId);
  return { ok: true, left: true };
}

export async function listCampaignMembersUseCase(
  authUser: AuthenticatedUser,
  campaignId: string,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(campaignId);
  if (!campaign) {
    throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  }
  const member = await repo.findCampaignMember(campaignId, authUser.userId);
  const canView =
    campaign.owner_id === authUser.userId ||
    member?.status === 'active' ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  if (!canView) {
    throw new AppError(403, 'FORBIDDEN_TABLE_MEMBER', 'Acesso restrito aos participantes da mesa.');
  }
  const members = await repo.listCampaignMembersByCampaign(campaignId);
  return { ok: true, members };
}

export async function manageCampaignMemberUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof campaignsManageMemberSchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) {
    throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  }
  const canManage =
    campaign.owner_id === authUser.userId ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  if (!canManage) {
    throw new AppError(
      403,
      'FORBIDDEN_TABLE_MASTER',
      'Somente o Mestre criador da mesa pode aprovar, expulsar, banir ou delegar funcoes locais.',
    );
  }

  const target = await repo.findCampaignMember(campaign.id, input.target_user_id);
  if (!target) {
    throw new AppError(404, 'MEMBER_NOT_FOUND', 'Membro ou candidato nao localizado.');
  }
  if (input.target_user_id === campaign.owner_id) {
    throw new AppError(400, 'CANNOT_ALTER_OWNER', 'O Mestre criador da mesa nao pode ser alterado.');
  }

  if (input.status === 'banned') {
    await repo.banPlayerFromGM(
      campaign.owner_id,
      target.user_id,
      input.ban_reason?.trim() || 'Banimento em nivel de Mestre',
    );
    await repo.createNotification({
      id: generateId('not'),
      user_id: target.user_id,
      category: 'mesas',
      title: `Banimento de Mesas: ${campaign.title}`,
      body: 'Voce foi banido pelo Mestre de suas campanhas atuais e futuras.',
      action_payload_json: JSON.stringify({ campaign_id: campaign.id }),
      is_read: 0,
      created_at: new Date().toISOString(),
    });
    const members = await repo.listCampaignMembersByCampaign(campaign.id);
    return { ok: true, members, banned_master_level: true };
  }

  const mappedStatus: 'pending' | 'active' | 'rejected' =
    input.status === 'kicked' || input.status === 'rejected'
      ? 'rejected'
      : input.status === 'active'
        ? 'active'
        : target.status;

  const nextTableRole =
    mappedStatus === 'rejected'
      ? 'jogador'
      : (input.table_role ?? (target.table_role === 'mestre' ? 'jogador' : target.table_role));

  const wasActive = target.status === 'active';
  if (!wasActive && mappedStatus === 'active') {
    if (campaign.occupied_slots >= campaign.max_slots) {
      throw new AppError(409, 'CAMPAIGN_FULL', 'Esta mesa ja atingiu o limite maximo de vagas.');
    }
    await repo.incrementCampaignOccupiedSlots(campaign.id);
  } else if (wasActive && mappedStatus === 'rejected') {
    await repo.decrementCampaignOccupiedSlots(campaign.id);
  }

  await repo.upsertCampaignMember({
    ...target,
    status: mappedStatus,
    table_role: nextTableRole,
  });

  await repo.createNotification({
    id: generateId('not'),
    user_id: target.user_id,
    category: 'mesas',
    title:
      mappedStatus === 'active'
        ? `Candidatura Aprovada: ${campaign.title}`
        : `Atualizacao de Mesa: ${campaign.title}`,
    body:
      mappedStatus === 'active'
        ? 'Sua entrada foi aprovada! Crie sua ficha de heroi na aba Personagens da mesa.'
        : input.status === 'kicked'
          ? 'Voce foi removido da mesa pelo Mestre.'
          : 'Sua solicitacao foi atualizada pelo Mestre da mesa.',
    action_payload_json: JSON.stringify({ campaign_id: campaign.id }),
    is_read: 0,
    created_at: new Date().toISOString(),
  });

  const members = await repo.listCampaignMembersByCampaign(campaign.id);
  return { ok: true, members };
}

export async function listGmBannedPlayersUseCase(
  authUser: AuthenticatedUser,
  repo: IArcanaRepository,
) {
  const bans = await repo.listGMBannedPlayers(authUser.userId);
  return { ok: true, bans };
}

export async function unbanPlayerFromGmUseCase(
  authUser: AuthenticatedUser,
  playerId: string,
  repo: IArcanaRepository,
) {
  await repo.unbanPlayerFromGM(authUser.userId, playerId);
  const bans = await repo.listGMBannedPlayers(authUser.userId);
  return { ok: true, bans };
}

export async function updateCampaignSettingsUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof campaignsUpdateSettingsSchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');

  const member = await repo.findCampaignMember(campaign.id, authUser.userId);
  const isOwnerOrAdmin =
    campaign.owner_id === authUser.userId ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  const isAssistant =
    member?.status === 'active' && member.table_role === 'assistente_mestre';
  if (!isOwnerOrAdmin && !isAssistant) {
    throw new AppError(403, 'FORBIDDEN_TABLE_MASTER', 'Permissao restrita ao Mestre da mesa.');
  }

  const ALLOWED_PATCH_KEYS = new Set([
    'chapter',
    'icon_name',
    'banner_preset',
    'age_rating',
    'tags',
    'sessions_count',
    'notice_board',
    'auto_approve_actions',
    'scene_access_mode',
    'xp_multiplier',
    'discord_voice_url',
    'discord_webhook_url',
    'channels',
    'world_clock',
    'factions',
    'world_maps',
    'diary_entries',
    'flags',
  ]);
  const OWNER_ONLY_PATCH_KEYS = new Set([
    'flags',
    'discord_webhook_url',
    'auto_approve_actions',
  ]);

  const prevState = parseJsonSafe(campaign.state_json);
  const nextState: Record<string, unknown> = { ...prevState };

  if (input.state_patch) {
    for (const [k, v] of Object.entries(input.state_patch)) {
      if (!ALLOWED_PATCH_KEYS.has(k)) continue;
      if (OWNER_ONLY_PATCH_KEYS.has(k) && !isOwnerOrAdmin) {
        throw new AppError(
          403,
          'FORBIDDEN_OWNER_SETTING',
          `Apenas o Mestre dono da mesa pode alterar a configuracao ${k}.`,
        );
      }
      nextState[k] = v;
    }
  }

  if (typeof nextState.xp_multiplier === 'number') {
    nextState.xp_multiplier = Math.min(5.0, Math.max(0.1, nextState.xp_multiplier));
  }
  if (typeof nextState.discord_voice_url === 'string' && nextState.discord_voice_url.trim()) {
    nextState.discord_voice_url = sanitizeUrl(nextState.discord_voice_url);
  }
  if (typeof nextState.discord_webhook_url === 'string' && nextState.discord_webhook_url.trim()) {
    nextState.discord_webhook_url = sanitizeUrl(nextState.discord_webhook_url);
  }
  if (typeof nextState.notice_board === 'string') {
    nextState.notice_board = sanitizeText(nextState.notice_board, 600);
  }
  if (Array.isArray(nextState.world_maps)) {
    if (nextState.world_maps.length > 25) {
      throw new AppError(400, 'WORLD_MAPS_LIMIT', 'Limite maximo rigido de 25 mapas globais por campanha.');
    }
    nextState.world_maps = (nextState.world_maps as Array<Record<string, unknown>>).map((m) => {
      const cleanMap = { ...m };
      if (typeof cleanMap.background_url === 'string' && cleanMap.background_url.trim()) {
        cleanMap.background_url = sanitizeUrl(cleanMap.background_url);
      }
      return cleanMap;
    });
  }
  if (Array.isArray(nextState.channels)) {
    nextState.channels = (nextState.channels as unknown[])
      .map((ch) => sanitizeText(String(ch ?? ''), 40))
      .filter((ch) => ch.length > 0)
      .slice(0, 3);
  }
  if (input.reactivate_75d && !isOwnerOrAdmin) {
    throw new AppError(
      403,
      'FORBIDDEN_OWNER_SETTING',
      'Apenas o Mestre dono da mesa pode reativar campanha arquivada.',
    );
  }

  const updated = {
    ...campaign,
    title: input.title ? sanitizeText(input.title, 80) : campaign.title,
    synopsis: input.synopsis ? sanitizeText(input.synopsis, 500) : campaign.synopsis,
    visibility: input.visibility ?? campaign.visibility,
    mode: input.mode ?? campaign.mode,
    schedule_text: input.schedule_text ? sanitizeText(input.schedule_text, 60) : campaign.schedule_text,
    state_json: JSON.stringify(nextState),
    is_inactive_archived: input.reactivate_75d ? 0 : (campaign.is_inactive_archived ?? 0),
    last_activity_at: new Date().toISOString(),
  };

  await repo.updateCampaign(updated);
  return { ok: true, campaign: updated };
}

export async function listCampaignCharactersUseCase(
  authUser: AuthenticatedUser,
  campaignId: string,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(campaignId);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  const member = await repo.findCampaignMember(campaignId, authUser.userId);
  const canView =
    campaign.owner_id === authUser.userId ||
    member?.status === 'active' ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  if (!canView) {
    throw new AppError(403, 'FORBIDDEN', 'Acesso restrito aos membros da campanha.');
  }
  const characters = await repo.listCharactersByCampaign(campaignId);
  return { ok: true, characters };
}

export async function listCampaignScenesUseCase(
  authUser: AuthenticatedUser,
  campaignId: string,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(campaignId);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  const member = await repo.findCampaignMember(campaignId, authUser.userId);
  const isLeader =
    campaign.owner_id === authUser.userId ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  const isMember = isLeader || member?.status === 'active';
  if (!isMember) {
    throw new AppError(403, 'FORBIDDEN', 'Entre na campanha para visualizar suas cenas.');
  }
  const all = await repo.listScenesByCampaign(campaignId);
  const scenes = isLeader ? all : all.filter((s) => s.is_active === 1);
  return { ok: true, scenes, total_count: all.length };
}

export async function upsertCampaignSceneUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof scenesUpsertSchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  if (
    campaign.owner_id !== authUser.userId &&
    authUser.role !== 'admin' &&
    authUser.role !== 'superadmin'
  ) {
    throw new AppError(403, 'FORBIDDEN_TABLE_MASTER', 'Apenas o Mestre da campanha pode editar a Oficina de Cenas.');
  }

  const prev = input.id ? await repo.findSceneById(input.id) : null;
  if (prev && prev.campaign_id !== campaign.id) {
    throw new AppError(
      403,
      'FORBIDDEN_CROSS_CAMPAIGN',
      'Esta cena pertence a outra campanha e nao pode ser sobrescrita.',
    );
  }
  const existing = await repo.listScenesByCampaign(campaign.id);
  const isUpdate = Boolean(prev && prev.campaign_id === campaign.id);
  if (!isUpdate && existing.length >= 18) {
    throw new AppError(
      409,
      'SCENES_LIMIT_REACHED',
      'Limite maximo rigido de 18 cenas por campanha atingido.',
    );
  }

  const nowIso = new Date().toISOString();
  const scene = {
    id: input.id && input.id.trim().length > 0 ? input.id.trim() : generateId('scn'),
    campaign_id: campaign.id,
    name: sanitizeText(input.name, 80),
    description: sanitizeText(input.description, 500),
    model_type: input.model_type,
    is_active: input.is_active ? 1 : 0,
    max_players: input.max_players,
    model_data_json: JSON.stringify(input.model_data),
    rules_data_json: JSON.stringify(input.rules_data),
    state_data_json: JSON.stringify(input.state_data),
    created_at: prev?.created_at ?? nowIso,
    updated_at: nowIso,
  };

  await repo.upsertScene(scene);
  return { ok: true, scene };
}

export async function deleteCampaignSceneUseCase(
  authUser: AuthenticatedUser,
  campaignId: string,
  sceneId: string,
  repo: IArcanaRepository,
) {
  const [campaign, scene] = await Promise.all([
    repo.findCampaignById(campaignId),
    repo.findSceneById(sceneId),
  ]);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  if (
    campaign.owner_id !== authUser.userId &&
    authUser.role !== 'admin' &&
    authUser.role !== 'superadmin'
  ) {
    throw new AppError(403, 'FORBIDDEN_TABLE_MASTER', 'Apenas o Mestre pode excluir cenas.');
  }
  if (!scene || scene.campaign_id !== campaign.id) {
    throw new AppError(404, 'SCENE_NOT_FOUND', 'Cena nao pertence a esta campanha.');
  }
  await repo.deleteScene(sceneId);
  return { ok: true, deleted_scene_id: sceneId };
}

/**
 * Execução autoritativa de Gatilhos No-Code (`[QUANDO] -> [SE] -> [ENTÃO]`) validada contra o banco.
 */
export async function triggerSceneActionUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof scenesTriggerSchema>,
  repo: IArcanaRepository,
) {
  const [campaign, scene] = await Promise.all([
    repo.findCampaignById(input.campaign_id),
    repo.findSceneById(input.scene_id),
  ]);
  if (!campaign || !scene || scene.campaign_id !== campaign.id) {
    throw new AppError(404, 'SCENE_NOT_FOUND', 'Cena nao localizada nesta campanha.');
  }
  const member = await repo.findCampaignMember(campaign.id, authUser.userId);
  const isLeader =
    campaign.owner_id === authUser.userId ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  if (!isLeader && member?.status !== 'active') {
    throw new AppError(403, 'FORBIDDEN', 'Apenas membros ativos podem acionar gatilhos na cena.');
  }
  if (scene.is_active === 0 && !isLeader) {
    throw new AppError(403, 'SCENE_INACTIVE', 'Esta cena ainda nao foi ativada pelo Mestre.');
  }

  let rules: Array<Record<string, unknown>> = [];
  try {
    rules = JSON.parse(scene.rules_data_json) as Array<Record<string, unknown>>;
  } catch {
    rules = [];
  }

  const stateData = parseJsonSafe(scene.state_data_json);
  const campaignState = parseJsonSafe(campaign.state_json);
  const character = await repo.findCharacterByUserAndCampaign(authUser.userId, campaign.id);
  const campaignScenes = await repo.listScenesByCampaign(campaign.id);
  const campaignSceneIds = new Set(campaignScenes.map((s) => s.id));

  const matchingRules = rules.filter((r) => {
    const trig = (r.trigger as Record<string, unknown> | undefined) ?? {};
    if (trig.type !== input.trigger_type) return false;
    if (
      (trig.type === 'enter_tile' || trig.type === 'interact_tile') &&
      trig.x !== undefined &&
      trig.y !== undefined
    ) {
      if (Number(input.params.x) !== Number(trig.x) || Number(input.params.y) !== Number(trig.y)) {
        return false;
      }
    }
    return true;
  });

  const logs: string[] = [];
  const toasts: string[] = [];
  let transferSceneId: string | null = null;

  for (const rule of matchingRules) {
    const conditions = (rule.conditions as Array<Record<string, unknown>> | undefined) ?? [];
    let conditionsPass = true;

    for (const cond of conditions) {
      const cType = cond.type as string | undefined;
      if (!cType || cType === 'always') continue;
      if (cType === 'has_item') {
        const itemId = String(cond.item_name ?? cond.item_id ?? '').toLowerCase();
        const slots = character ? (JSON.parse(character.slots_json) as string[]) : [];
        if (!slots.some((s) => s.toLowerCase().includes(itemId))) {
          conditionsPass = false;
        }
      } else if (cType === 'attribute_gte') {
        const attrKey = String(cond.attribute ?? 'corpo').toLowerCase();
        const minVal = Number(cond.value ?? 1);
        const attrs = character ? parseJsonSafe(character.attributes_json) : {};
        if (Number(attrs[attrKey] ?? 0) < minVal) {
          conditionsPass = false;
        }
      } else if (cType === 'faction_gte') {
        const facName = String(cond.faction_name ?? '').toLowerCase();
        const minRep = Number(cond.value ?? 0);
        const factions = (campaignState.factions as Array<Record<string, unknown>> | undefined) ?? [];
        const matched = factions.find((f) => String(f.name ?? '').toLowerCase() === facName);
        if (Number(matched?.reputation ?? 0) < minRep) {
          conditionsPass = false;
        }
      }
    }

    const effectsList = conditionsPass
      ? ((rule.effects as Array<Record<string, unknown>> | undefined) ?? [])
      : ((rule.fallback_effects as Array<Record<string, unknown>> | undefined) ?? []);

    for (const eff of effectsList) {
      const eType = eff.type as string | undefined;
      const params = (eff.params as Record<string, unknown> | undefined) ?? {};
      if (eType === 'show_toast') {
        toasts.push(sanitizeText(String(params.message ?? 'Gatilho acionado.'), 240));
      } else if (eType === 'log_diary') {
        const txt = sanitizeText(String(params.text ?? 'Evento registrado na cena.'), 400);
        logs.push(txt);
        const entries = (campaignState.diary_entries as Array<Record<string, unknown>> | undefined) ?? [];
        entries.unshift({
          id: generateId('dia'),
          scope: 'cronica',
          title: `Evento: ${scene.name}`,
          content: txt,
          visible_to_players: true,
          author_id: authUser.userId,
          created_at: new Date().toISOString(),
        });
        campaignState.diary_entries = entries.slice(0, 200);
      } else if (eType === 'transfer_scene') {
        const targetId = String(params.target_scene_id ?? '');
        if (campaignSceneIds.has(targetId)) {
          transferSceneId = targetId;
        }
      } else if (eType === 'award_item' && character) {
        const slots = JSON.parse(character.slots_json) as string[];
        const itemLabel = sanitizeText(String(params.item_name ?? params.item_id ?? 'Relíquia'), 80);
        slots.push(itemLabel);
        await repo.upsertCharacter({
          ...character,
          slots_json: JSON.stringify(slots.slice(0, 24)),
          updated_at: new Date().toISOString(),
        });
      } else if ((eType === 'apply_damage' || eType === 'heal_anima') && character) {
        const statuses = parseJsonSafe(character.statuses_json);
        const cur = Number(statuses.anima_current ?? 10);
        const max = Number(statuses.anima_max ?? 10);
        const rawDelta = Number(params.amount ?? 2);
        const delta = Number.isFinite(rawDelta)
          ? Math.min(100, Math.max(0, Math.round(rawDelta)))
          : 2;
        statuses.anima_current =
          eType === 'apply_damage' ? Math.max(0, cur - delta) : Math.min(max, cur + delta);
        await repo.upsertCharacter({
          ...character,
          statuses_json: JSON.stringify(statuses),
          updated_at: new Date().toISOString(),
        });
      }
    }
  }

  stateData.last_triggered = {
    type: input.trigger_type,
    params: input.params,
    by: authUser.userId,
    at: new Date().toISOString(),
  };

  await repo.upsertScene({
    ...scene,
    state_data_json: JSON.stringify(stateData),
    updated_at: new Date().toISOString(),
  });
  await repo.updateCampaign({
    ...campaign,
    state_json: JSON.stringify(campaignState),
    last_activity_at: new Date().toISOString(),
  });

  return {
    ok: true,
    matched_rules: matchingRules.length,
    toasts,
    logs,
    transfer_scene_id: transferSceneId,
    scene_state: stateData,
  };
}
