import type { z } from 'zod';
import type { IArcanaRepository } from '../../data/interfaces';
import { assertRole } from '../../middlewares/auth_middleware';
import { AppError } from '../../middlewares/error_handler';
import type {
  announcementsCreateSchema,
  chatModerateActionCardSchema,
  chatSendMessageSchema,
  communitiesOverviewSchema,
  forumCommentSchema,
  forumCreateTopicSchema,
  guildsBoostSchema,
  guildsCreateSchema,
  guildsUpdateWorldSchema,
} from '../../schemas/sync_schemas';
import type { AuthenticatedUser } from '../../types/env';
import { generateId } from '../../utils/crypto_jwt';
import { sanitizeText } from '../../utils/sanitize';
import { executeUniversalRoll, parseChatCommand } from './universal_rpg_engine';

function guildBenefitsForLevel(level: number) {
  return {
    level,
    max_members: 20 + (level - 1) * 20,
    max_masters: 2 + (level - 1) * 2,
    max_channels: 2 + level,
    max_clans: 1 + (level - 1) * 2,
    max_custom_roles: 3 + (level - 1) * 3,
  };
}

function extractCampaignIdFromChannel(
  channelId: string,
  explicitCampaignId?: string,
): string | null {
  if (explicitCampaignId && explicitCampaignId.trim().length > 0) {
    return explicitCampaignId.trim();
  }
  if (channelId.startsWith('cmp:')) {
    const parts = channelId.split(':');
    return parts[1]?.trim() || null;
  }
  return null;
}

export async function getCommunitiesOverviewUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof communitiesOverviewSchema>,
  repo: IArcanaRepository,
) {
  if (input.channel_id.startsWith('dm:')) {
    throw new AppError(403, 'FORBIDDEN_DM_CHANNEL', 'Use o modulo privado de DMs para conversar 1-a-1.');
  }

  const isPlatformAdmin = authUser.role === 'admin' || authUser.role === 'superadmin';
  const campaignId = extractCampaignIdFromChannel(input.channel_id, input.campaign_id);
  let canSeeGmRolls = authUser.role === 'mestre' || isPlatformAdmin;

  if (campaignId) {
    const [campaign, membership] = await Promise.all([
      repo.findCampaignById(campaignId),
      repo.findCampaignMember(campaignId, authUser.userId),
    ]);
    if (!campaign) {
      throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha do canal nao encontrada.');
    }
    const isActiveMember =
      campaign.owner_id === authUser.userId ||
      membership?.status === 'active' ||
      isPlatformAdmin;
    if (!isActiveMember) {
      throw new AppError(
        403,
        'FORBIDDEN_CAMPAIGN_CHANNEL',
        'Apenas membros ativos desta campanha podem ler seus canais.',
      );
    }
    // Regra de Rebaixamento Local: apenas o Mestre/Auxiliar desta campanha ou Admin enxerga /gmroll
    canSeeGmRolls =
      campaign.owner_id === authUser.userId ||
      (membership?.status === 'active' &&
        (membership.table_role === 'mestre' || membership.table_role === 'assistente_mestre')) ||
      isPlatformAdmin;
  }

  const [guilds, forumTopics, rawMessages, announcements, userProfile] = await Promise.all([
    repo.listGuilds(),
    repo.listForumTopics(),
    repo.listChatMessages(input.channel_id),
    repo.listAnnouncements(),
    repo.findProfileByUserId(authUser.userId),
  ]);

  const myHandle = userProfile?.username.toLowerCase() ?? '';

  const messages = rawMessages.filter((m) => {
    if (!m.dice_roll_json) return true;
    try {
      const meta = JSON.parse(m.dice_roll_json) as Record<string, unknown>;
      if (meta.msg_type === 'whisper') {
        const target = String(meta.whisper_target ?? '').toLowerCase();
        return m.sender_id === authUser.userId || target === myHandle;
      }
      if (meta.msg_type === 'gmroll') {
        return m.sender_id === authUser.userId || canSeeGmRolls;
      }
      return true;
    } catch {
      return true;
    }
  });

  return {
    ok: true,
    channel_id: input.channel_id,
    announcements,
    guilds,
    forum_topics: forumTopics,
    messages,
  };
}

export async function createAnnouncementUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof announcementsCreateSchema>,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['admin', 'superadmin']);
  const ann = {
    id: generateId('ann'),
    author_id: authUser.userId,
    tag: input.tag.trim().toUpperCase(),
    title: input.title.trim(),
    summary: input.summary.trim(),
    created_at: new Date().toISOString(),
  };
  await repo.createAnnouncement(ann);
  return { ok: true, announcement: ann };
}

export async function createForumTopicUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof forumCreateTopicSchema>,
  repo: IArcanaRepository,
) {
  const profile = await repo.findProfileByUserId(authUser.userId);
  const handle = profile ? `@${profile.username}` : `@${authUser.email.split('@')[0] ?? 'heroi'}`;
  const topic = {
    id: generateId('top'),
    author_id: authUser.userId,
    author_handle: handle,
    category: sanitizeText(input.category, 40),
    title: sanitizeText(input.title, 120),
    content: sanitizeText(input.content, 1500),
    upvotes: 1,
    replies_count: 0,
    pinned: 0,
    created_at: new Date().toISOString(),
  };

  await repo.createForumTopic(topic);
  return { ok: true, topic };
}

export async function upvoteForumTopicUseCase(
  userId: string,
  topicId: string,
  repo: IArcanaRepository,
) {
  const result = await repo.voteForumTopic(topicId, userId);
  if (!result) {
    throw new AppError(404, 'TOPIC_NOT_FOUND', 'Topico nao localizado.');
  }
  return { ok: true, topic: result.topic, voted: result.voted };
}

export async function getForumTopicDetailUseCase(
  topicId: string,
  repo: IArcanaRepository,
) {
  const [topics, comments] = await Promise.all([
    repo.listForumTopics(),
    repo.listForumComments(topicId),
  ]);
  const topic = topics.find((t) => t.id === topicId);
  if (!topic) throw new AppError(404, 'TOPIC_NOT_FOUND', 'Topico nao localizado.');
  return { ok: true, topic, comments };
}

export async function createForumCommentUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof forumCommentSchema>,
  repo: IArcanaRepository,
) {
  const profile = await repo.findProfileByUserId(authUser.userId);
  const handle = profile ? `@${profile.username}` : '@heroi';
  const comment = {
    id: generateId('cmt'),
    topic_id: input.topic_id,
    author_id: authUser.userId,
    author_handle: handle,
    content: input.content.trim(),
    created_at: new Date().toISOString(),
  };
  await repo.createForumComment(comment);
  const comments = await repo.listForumComments(input.topic_id);
  return { ok: true, comment, comments };
}

export async function sendChatMessageUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof chatSendMessageSchema>,
  repo: IArcanaRepository,
) {
  if (input.channel_id.startsWith('dm:')) {
    throw new AppError(403, 'FORBIDDEN_DM_CHANNEL', 'Use dm.send_message para mensagens diretas 1-a-1.');
  }

  const profile = await repo.findProfileByUserId(authUser.userId);
  const senderHandle = profile
    ? `@${profile.username}`
    : `@${authUser.email.split('@')[0] ?? 'heroi'}`;

  let effectiveRole: string = authUser.role;
  let autoApprove = false;
  const resolvedCampaignId = extractCampaignIdFromChannel(input.channel_id, input.campaign_id);
  const isPlatformAdmin = authUser.role === 'admin' || authUser.role === 'superadmin';
  if (resolvedCampaignId) {
    const campaign = await repo.findCampaignById(resolvedCampaignId);
    if (!campaign) {
      throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
    }
    const mem = await repo.findCampaignMember(campaign.id, authUser.userId);
    if (campaign.owner_id !== authUser.userId && mem?.status !== 'active' && !isPlatformAdmin) {
      throw new AppError(
        403,
        'FORBIDDEN_CAMPAIGN_CHANNEL',
        'Apenas participantes ativos da mesa podem enviar mensagens neste canal.',
      );
    }
    if (campaign.owner_id === authUser.userId) effectiveRole = 'mestre';
    else if (mem?.table_role) effectiveRole = mem.table_role;
    else if (isPlatformAdmin) effectiveRole = authUser.role;
    else effectiveRole = 'jogador';

    try {
      const st = JSON.parse(campaign.state_json) as Record<string, unknown>;
      autoApprove = Boolean(st.auto_approve_actions);
    } catch {
      autoApprove = false;
    }
    await repo.touchCampaignActivity(campaign.id, new Date().toISOString());
  }

  if (
    (input.persona === 'narrador' || input.persona === 'npc') &&
    effectiveRole === 'jogador' &&
    !isPlatformAdmin
  ) {
    throw new AppError(
      403,
      'FORBIDDEN_GM_PERSONA',
      'Apenas o Mestre ou Auxiliar da mesa pode narrar ou falar como NPC.',
    );
  }

  let replyPreview: string | null = null;
  if (input.reply_to_id) {
    const parent = await repo.findChatMessageById(input.reply_to_id);
    if (parent) {
      if (parent.channel_id !== input.channel_id) {
        throw new AppError(
          403,
          'FORBIDDEN_CROSS_CHANNEL_REPLY',
          'Nao e permitido citar mensagem de outro canal.',
        );
      }
      replyPreview = `${parent.sender_handle}: ${parent.content.slice(0, 48)}`;
    }
  }

  const parsedCmd = parseChatCommand(
    sanitizeText(input.content, 600),
    senderHandle,
    effectiveRole,
  );

  let rollData = parsedCmd.rollResult;
  if (!rollData && input.with_3d6_roll) {
    rollData = executeUniversalRoll({
      expression: input.roll_expression?.trim() || '3d6',
      label: input.roll_label ? sanitizeText(input.roll_label, 60) : 'ROLAGEM NA TAVERNA',
    });
  }

  let finalActionCard = parsedCmd.actionCard;
  if (finalActionCard && autoApprove) {
    finalActionCard = { ...finalActionCard, status: 'approved' };
  }

  const cleanNpcName = parsedCmd.npcName ?? (input.npc_name ? sanitizeText(input.npc_name, 60) : undefined);

  const metadata: Record<string, unknown> = {
    ...(rollData ?? {}),
    msg_type: parsedCmd.msgType === 'ic' && input.persona !== 'ic' ? input.persona : parsedCmd.msgType,
    persona: input.persona,
    ...(cleanNpcName ? { npc_name: cleanNpcName } : {}),
    ...(parsedCmd.whisperTargetHandle ? { whisper_target: parsedCmd.whisperTargetHandle } : {}),
    ...(finalActionCard ? { action_card: finalActionCard } : {}),
  };

  const hasMeta =
    Boolean(rollData) ||
    metadata.msg_type !== 'ic' ||
    input.persona !== 'ic' ||
    Boolean(finalActionCard);

  const message = {
    id: generateId('msg'),
    channel_id: input.channel_id,
    sender_id: authUser.userId,
    sender_handle: senderHandle,
    sender_role: authUser.role,
    content: parsedCmd.cleanContent,
    reply_to_id: input.reply_to_id ?? null,
    reply_preview: replyPreview,
    dice_roll_json: hasMeta ? JSON.stringify(metadata) : null,
    created_at: new Date().toISOString(),
  };

  await repo.createChatMessage(message);
  return { ok: true, message, dice_roll: rollData ?? null };
}

export async function moderateChatActionCardUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof chatModerateActionCardSchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  const member = await repo.findCampaignMember(campaign.id, authUser.userId);
  const canModerate =
    campaign.owner_id === authUser.userId ||
    member?.table_role === 'assistente_mestre' ||
    authUser.role === 'admin' ||
    authUser.role === 'superadmin';
  if (!canModerate) {
    throw new AppError(403, 'FORBIDDEN_TABLE_MASTER', 'Apenas Mestre ou Auxiliar pode aprovar acoes.');
  }

  const msg = await repo.findChatMessageById(input.message_id);
  if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Mensagem nao localizada.');
  if (msg.channel_id.startsWith('cmp:') && !msg.channel_id.startsWith(`cmp:${campaign.id}`)) {
    throw new AppError(
      403,
      'FORBIDDEN_CROSS_CAMPAIGN',
      'Este cartao pertence a outra campanha.',
    );
  }

  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(msg.dice_roll_json ?? '{}') as Record<string, unknown>;
  } catch {
    meta = {};
  }
  const card = (meta.action_card as Record<string, unknown> | undefined) ?? {};
  if (card.status === 'approved' || card.status === 'rejected') {
    throw new AppError(
      409,
      'ACTION_ALREADY_MODERATED',
      'Este cartao de acao ja foi moderado anteriormente.',
    );
  }
  card.status = input.decision;
  meta.action_card = card;

  const rawHours = Number(card.hours_advance ?? 0);
  const hoursAdvance = Number.isFinite(rawHours) ? Math.min(240, Math.max(0, rawHours)) : 0;
  if (input.decision === 'approved' && hoursAdvance > 0) {
    try {
      const cmpState = JSON.parse(campaign.state_json) as Record<string, unknown>;
      const clock = (cmpState.world_clock as Record<string, unknown> | undefined) ?? {
        hour: 8,
        day: 1,
        month: 1,
        year: 1,
      };
      const curHour = Number(clock.hour ?? 8) + hoursAdvance;
      clock.day = Number(clock.day ?? 1) + Math.floor(curHour / 24);
      clock.hour = curHour % 24;
      cmpState.world_clock = clock;
      await repo.updateCampaign({
        ...campaign,
        state_json: JSON.stringify(cmpState),
        last_activity_at: new Date().toISOString(),
      });
    } catch {
      // ignora erro de parse
    }
  }

  if (input.decision === 'approved') {
    const isLongRest = card.card_type === 'rest' && card.subtype === 'longo';
    const rawHeal = Number(card.heal_amount ?? 0);
    const healAmount = Number.isFinite(rawHeal)
      ? Math.min(100, Math.max(0, Math.round(rawHeal)))
      : 0;
    if (isLongRest || healAmount > 0) {
      const char = await repo.findCharacterByUserAndCampaign(msg.sender_id, campaign.id);
      if (char) {
        try {
          const st = JSON.parse(char.statuses_json) as Record<string, unknown>;
          const hpMax = Number(st.hp_max ?? 20);
          const animaMax = Number(st.anima_max ?? 10);
          if (isLongRest) {
            st.hp_current = hpMax;
            st.anima_current = animaMax;
            st.exhaustion = Math.max(0, Number(st.exhaustion ?? 0) - 1);
          } else {
            st.hp_current = Math.min(hpMax, Number(st.hp_current ?? hpMax) + healAmount);
            if (card.card_type === 'rest') {
              st.anima_current = Math.min(
                animaMax,
                Number(st.anima_current ?? animaMax) + Math.ceil(healAmount / 2),
              );
            }
          }
          await repo.upsertCharacter({
            ...char,
            statuses_json: JSON.stringify(st),
            updated_at: new Date().toISOString(),
          });
        } catch {
          // ignora erro de parse na ficha
        }
      }
    }
  }

  await repo.deleteChatMessage(msg.id);
  const updatedMsg = {
    ...msg,
    dice_roll_json: JSON.stringify(meta),
    content: `${msg.content} [${input.decision === 'approved' ? 'APROVADO' : 'RECUSADO'}]`,
  };
  await repo.createChatMessage(updatedMsg);
  return { ok: true, message: updatedMsg };
}

export async function deleteChatMessageUseCase(
  authUser: AuthenticatedUser,
  messageId: string,
  campaignId: string | undefined,
  repo: IArcanaRepository,
) {
  const msg = await repo.findChatMessageById(messageId);
  if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Mensagem nao localizada.');

  if (
    msg.channel_id.startsWith('dm:') &&
    msg.sender_id !== authUser.userId &&
    authUser.role !== 'superadmin'
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Sem permissao para apagar mensagem privada alheia.');
  }

  let isTableMaster = false;
  if (campaignId) {
    const cmp = await repo.findCampaignById(campaignId);
    isTableMaster = Boolean(
      cmp &&
        cmp.owner_id === authUser.userId &&
        msg.channel_id.startsWith(`cmp:${cmp.id}`),
    );
  }

  if (
    msg.sender_id !== authUser.userId &&
    !isTableMaster &&
    authUser.role !== 'admin' &&
    authUser.role !== 'superadmin'
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Sem permissao para apagar esta mensagem.');
  }
  await repo.deleteChatMessage(messageId);
  return { ok: true, deleted_id: messageId };
}

export async function clearChatChannelUseCase(
  authUser: AuthenticatedUser,
  channelId: string,
  campaignId: string,
  repo: IArcanaRepository,
) {
  const cmp = await repo.findCampaignById(campaignId);
  if (!cmp) throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha nao encontrada.');
  if (cmp.owner_id !== authUser.userId && authUser.role !== 'superadmin') {
    throw new AppError(403, 'FORBIDDEN_TABLE_MASTER', 'Apenas o Mestre dono da mesa pode limpar o historico.');
  }
  if (authUser.role !== 'superadmin' && !channelId.startsWith(`cmp:${cmp.id}`)) {
    throw new AppError(
      403,
      'FORBIDDEN_CHANNEL_SCOPE',
      'Este canal nao pertence a campanha informada.',
    );
  }
  await repo.clearChatChannel(channelId);
  return { ok: true, channel_id: channelId };
}

export async function createGuildUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof guildsCreateSchema>,
  repo: IArcanaRepository,
) {
  assertRole(authUser.role, ['mestre', 'admin', 'superadmin']);
  const cleanTag = input.tag.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  if (cleanTag.length < 2) {
    throw new AppError(400, 'INVALID_GUILD_TAG', 'A tag da guilda precisa ter pelo menos 2 caracteres.');
  }

  const existing = await repo.listGuilds();
  if (existing.some((g) => g.tag.toUpperCase() === cleanTag)) {
    throw new AppError(409, 'GUILD_TAG_TAKEN', `A tag [${cleanTag}] ja esta em uso.`);
  }

  const benefits = guildBenefitsForLevel(1);
  const guild = {
    id: generateId('gld'),
    leader_id: authUser.userId,
    name: sanitizeText(input.name, 60),
    tag: cleanTag,
    description: sanitizeText(input.description, 300),
    member_count: 1,
    active_tables_count: 0,
    boost_points: 0,
    boost_goal: 0,
    shared_world_json: JSON.stringify({
      world: sanitizeText(input.shared_world_name, 60),
      season: sanitizeText(input.current_season, 60),
      ...benefits,
      clans: [],
      wiki: [],
      channels: ['#taverna-guilda', '#world-wiki'],
    }),
    created_at: new Date().toISOString(),
  };

  await repo.createGuild(guild);
  return { ok: true, guild };
}

/**
 * Recurso Guild Boost (financiamento pago) desativado conforme regra de versão gratuita.
 */
export async function boostGuildUseCase(
  _input: z.infer<typeof guildsBoostSchema>,
  _repo: IArcanaRepository,
) {
  throw new AppError(
    403,
    'PAID_FEATURE_DISABLED',
    'Guild Boost e uma funcao paga desativada neste ambiente gratuito.',
  );
}

export async function updateGuildWorldUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof guildsUpdateWorldSchema>,
  repo: IArcanaRepository,
) {
  const all = await repo.listGuilds();
  const current = all.find((g) => g.id === input.guild_id);
  if (!current) throw new AppError(404, 'GUILD_NOT_FOUND', 'Guilda nao localizada.');
  const isAdmin = authUser.role === 'admin' || authUser.role === 'superadmin';
  if (current.leader_id !== authUser.userId && !isAdmin) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Apenas o Anfitriao criador da guilda ou Administradores editam a World Wiki / Clas.',
    );
  }

  let prevWorld: Record<string, unknown> = {};
  try {
    prevWorld = JSON.parse(current.shared_world_json) as Record<string, unknown>;
  } catch {
    prevWorld = {};
  }

  const nextWorld: Record<string, unknown> = { ...prevWorld };
  const patch = input.world_patch;
  if (typeof patch.world === 'string') {
    nextWorld.world = sanitizeText(patch.world, 80);
  }
  if (typeof patch.season === 'string') {
    nextWorld.season = sanitizeText(patch.season, 80);
  }
  if (Array.isArray(patch.clans)) {
    const maxClans = Number(prevWorld.max_clans ?? 1);
    if (patch.clans.length > maxClans) {
      throw new AppError(
        400,
        'GUILD_CLAN_LIMIT',
        `Limite maximo de ${maxClans} cla(s) por guilda atingido.`,
      );
    }
    nextWorld.clans = patch.clans;
  }
  if (Array.isArray(patch.wiki)) {
    nextWorld.wiki = patch.wiki.slice(0, 60);
  }
  if (Array.isArray(patch.channels)) {
    const maxChannels = Number(prevWorld.max_channels ?? 3);
    nextWorld.channels = (patch.channels as unknown[])
      .map((c) => sanitizeText(String(c ?? ''), 40))
      .filter((c) => c.length > 0)
      .slice(0, maxChannels);
  }

  const updated = {
    ...current,
    shared_world_json: JSON.stringify(nextWorld),
  };
  await repo.updateGuild(updated);
  return { ok: true, guild: updated };
}
