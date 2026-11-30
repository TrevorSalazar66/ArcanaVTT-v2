import type { z } from 'zod';
import type { IArcanaRepository } from '../../data/interfaces';
import { AppError } from '../../middlewares/error_handler';
import type {
  charactersUpsertSchema,
  dmListMessagesSchema,
  dmSendMessageSchema,
  socialAddFriendSchema,
  socialGetProfileSchema,
  socialRespondFriendSchema,
} from '../../schemas/sync_schemas';
import { generateId } from '../../utils/crypto_jwt';
import { sanitizeText } from '../../utils/sanitize';
import {
  extractPrivacyFromContactsJson,
  stripPrivateMetaFromContactsJson,
} from './setup_user_profile';
import { executeUniversalRoll } from './universal_rpg_engine';

export function buildDmChannelId(userA: string, userB: string): string {
  const sorted = [userA, userB].sort();
  return `dm:${sorted[0]}__${sorted[1]}`;
}

export async function getSocialOverviewUseCase(userId: string, repo: IArcanaRepository) {
  const [friends, notifications, characters] = await Promise.all([
    repo.listFriendships(userId),
    repo.listNotifications(userId),
    repo.listCharactersByUser(userId),
  ]);

  return {
    ok: true,
    friends,
    notifications,
    characters,
    unread_count: notifications.filter((n) => n.is_read === 0).length,
  };
}

/**
 * Retorna Perfil Social Estilo Discord SEM expor e-mail privado (Sigilo LGPD).
 * Inclui campanhas em comum (`mutual_campaigns`) e Vitrine da Taverna com dados para Drill-Down.
 */
export async function getSocialProfileUseCase(
  requesterId: string,
  input: z.infer<typeof socialGetProfileSchema>,
  repo: IArcanaRepository,
) {
  const targetProfile = input.user_id
    ? await repo.findProfileByUserId(input.user_id)
    : input.username
      ? await repo.findProfileByUsername(input.username.replace(/^@+/, ''))
      : await repo.findProfileByUserId(requesterId);

  if (!targetProfile) {
    throw new AppError(404, 'PROFILE_NOT_FOUND', 'Perfil nao encontrado.');
  }

  const [targetUser, targetMemberships, reqMemberships, allCampaigns, targetChars, allSystems, reqFriends] =
    await Promise.all([
      repo.findUserById(targetProfile.user_id),
      repo.listCampaignMembershipsByUser(targetProfile.user_id),
      repo.listCampaignMembershipsByUser(requesterId),
      repo.listCampaigns(),
      repo.listCharactersByUser(targetProfile.user_id),
      repo.listSystems(),
      repo.listFriendships(requesterId),
    ]);

  const isSelf = requesterId === targetProfile.user_id;
  const isFriend = reqFriends.some(
    (f) => f.friend_id === targetProfile.user_id && f.status === 'accepted',
  );
  const privacy = extractPrivacyFromContactsJson(targetProfile.contacts_json ?? '{}');

  const reqCmpIds = new Set(
    reqMemberships.filter((m) => m.status === 'active').map((m) => m.campaign_id),
  );
  const targetActiveIds = new Set(
    targetMemberships.filter((m) => m.status === 'active').map((m) => m.campaign_id),
  );

  const mutualCampaigns = allCampaigns
    .filter((c) => reqCmpIds.has(c.id) && targetActiveIds.has(c.id))
    .map((c) => ({ id: c.id, title: c.title, mode: c.mode }));

  const targetCampaignsList = allCampaigns
    .filter((c) => {
      const participates = targetActiveIds.has(c.id) || c.owner_id === targetProfile.user_id;
      if (!participates) return false;
      if (isSelf || reqCmpIds.has(c.id)) return true;
      return c.visibility !== 'privada' && privacy.allow_private_campaign_discovery;
    })
    .map((c) => ({ id: c.id, title: c.title, system_id: c.system_id, owner_id: c.owner_id }));

  const sysCount = new Map<string, number>();
  for (const c of targetCampaignsList) {
    sysCount.set(c.system_id, (sysCount.get(c.system_id) ?? 0) + 1);
  }
  const systemsRanked = Array.from(sysCount.entries()).map(([sysId, count]) => {
    const foundSys = allSystems.find((s) => s.id === sysId);
    const tier =
      count >= 30
        ? 'Mestre do Sistema'
        : count >= 11
          ? 'Veterano'
          : count >= 3
            ? 'Praticante'
            : 'Iniciante';
    return {
      system_id: sysId,
      system_name: foundSys?.name ?? 'Motor Universal',
      campaigns_count: count,
      experience_tier: tier,
    };
  });

  let contacts: Record<string, string> = {};
  try {
    contacts = JSON.parse(
      stripPrivateMetaFromContactsJson(targetProfile.contacts_json ?? '{}'),
    ) as Record<string, string>;
  } catch {
    contacts = {};
  }

  const canViewShowcase =
    isSelf ||
    privacy.showcase_privacy === 'public' ||
    (privacy.showcase_privacy === 'friends' && isFriend);

  return {
    ok: true,
    profile: {
      user_id: targetProfile.user_id,
      username: targetProfile.username,
      display_name: targetProfile.display_name,
      bio: targetProfile.bio,
      avatar_icon: targetProfile.avatar_icon,
      role: targetUser?.role ?? 'jogador',
      oauth_verified: true,
      reputation_points: targetProfile.reputation_points,
      created_at: targetUser?.created_at ?? '',
      contacts,
      privacy: isSelf ? privacy : undefined,
    },
    mutual_campaigns: mutualCampaigns,
    showcase: canViewShowcase
      ? {
          restricted: false,
          campaigns_as_player: targetMemberships.filter(
            (m) => m.status === 'active' && m.table_role === 'jogador',
          ).length,
          campaigns_as_master: targetCampaignsList.filter(
            (c) => c.owner_id === targetProfile.user_id,
          ).length,
          characters_count: targetChars.length,
          systems_ranked: systemsRanked,
          campaigns_list: targetCampaignsList,
          characters_list: targetChars.map((ch) => ({
            id: ch.id,
            name: ch.name,
            title: ch.title,
            level: ch.level,
            campaign_id: ch.campaign_id,
          })),
        }
      : {
          restricted: true,
          campaigns_as_player: 0,
          campaigns_as_master: 0,
          characters_count: 0,
          systems_ranked: [],
          campaigns_list: [],
          characters_list: [],
        },
  };
}

export async function markNotificationsReadUseCase(
  userId: string,
  notificationId: string | undefined,
  repo: IArcanaRepository,
) {
  await repo.markNotificationsRead(userId, notificationId);
  const notifications = await repo.listNotifications(userId);
  return {
    ok: true,
    unread_count: notifications.filter((n) => n.is_read === 0).length,
  };
}

export async function addFriendUseCase(
  userId: string,
  input: z.infer<typeof socialAddFriendSchema>,
  repo: IArcanaRepository,
) {
  const cleanHandle = input.username.replace(/^@+/, '').trim().toLowerCase();

  const [targetProfile, requesterProfile, requesterFriends] = await Promise.all([
    repo.findProfileByUsername(cleanHandle),
    repo.findProfileByUserId(userId),
    repo.listFriendships(userId),
  ]);

  if (!targetProfile) {
    throw new AppError(
      404,
      'USER_NOT_FOUND',
      `Nenhum aventureiro encontrado com o identificador @${cleanHandle}.`,
    );
  }
  if (targetProfile.user_id === userId) {
    throw new AppError(400, 'SELF_FRIEND_INVALID', 'Voce nao pode adicionar a si mesmo como aliado.');
  }

  const targetFriends = await repo.listFriendships(targetProfile.user_id);
  const isBlocked =
    targetFriends.some((f) => f.friend_id === userId && f.status === 'blocked') ||
    requesterFriends.some((f) => f.friend_id === targetProfile.user_id && f.status === 'blocked');
  if (isBlocked) {
    throw new AppError(403, 'USER_BLOCKED', 'Nao e possivel enviar pedido de amizade a este usuario.');
  }

  const incomingFromTarget = requesterFriends.find(
    (f) =>
      f.friend_id === targetProfile.user_id &&
      f.status === 'pending' &&
      f.presence_activity === 'Aguardando resposta',
  );
  const nowIso = new Date().toISOString();

  if (incomingFromTarget) {
    const acceptedForMe = {
      user_id: userId,
      friend_id: targetProfile.user_id,
      friend_username: targetProfile.username,
      friend_display_name: targetProfile.display_name,
      status: 'accepted' as const,
      presence_status: 'online' as const,
      presence_activity: 'Aliado Confirmado',
      updated_at: nowIso,
    };
    await Promise.all([
      repo.addFriendship(acceptedForMe),
      repo.addFriendship({
        user_id: targetProfile.user_id,
        friend_id: userId,
        friend_username: requesterProfile?.username ?? 'heroi',
        friend_display_name: requesterProfile?.display_name ?? 'Aventureiro',
        status: 'accepted',
        presence_status: 'online',
        presence_activity: 'Aliado Confirmado',
        updated_at: nowIso,
      }),
    ]);
    return { ok: true, friendship: acceptedForMe };
  }

  const sentRecord = {
    user_id: userId,
    friend_id: targetProfile.user_id,
    friend_username: targetProfile.username,
    friend_display_name: targetProfile.display_name,
    status: 'pending' as const,
    presence_status: 'online' as const,
    presence_activity: 'Solicitacao enviada',
    updated_at: nowIso,
  };
  await repo.addFriendship(sentRecord);

  // Registra solicitação recebida para o outro usuário aceitar ou recusar
  await repo.addFriendship({
    user_id: targetProfile.user_id,
    friend_id: userId,
    friend_username: requesterProfile?.username ?? 'heroi',
    friend_display_name: requesterProfile?.display_name ?? 'Aventureiro',
    status: 'pending',
    presence_status: 'online',
    presence_activity: 'Aguardando resposta',
    updated_at: nowIso,
  });

  await repo.createNotification({
    id: generateId('not'),
    user_id: targetProfile.user_id,
    category: 'social',
    title: 'Solicitação de Amizade',
    body: `@${requesterProfile?.username ?? 'aventureiro'} enviou um pedido de amizade.`,
    action_payload_json: JSON.stringify({ friend_user_id: userId }),
    is_read: 0,
    created_at: nowIso,
  });

  return { ok: true, friendship: sentRecord };
}

export async function respondFriendUseCase(
  userId: string,
  input: z.infer<typeof socialRespondFriendSchema>,
  repo: IArcanaRepository,
) {
  const nowIso = new Date().toISOString();
  const [myFriends, peerFriends] = await Promise.all([
    repo.listFriendships(userId),
    repo.listFriendships(input.friend_user_id),
  ]);

  if (input.decision === 'reject' || input.decision === 'remove') {
    await repo.removeFriendship(userId, input.friend_user_id);
    const peerBlockedMe = peerFriends.some((f) => f.friend_id === userId && f.status === 'blocked');
    if (!peerBlockedMe) {
      await repo.removeFriendship(input.friend_user_id, userId);
    }
    return { ok: true, status: input.decision };
  }

  const isBlockedByPeer = peerFriends.some(
    (f) => f.friend_id === userId && f.status === 'blocked',
  );
  if (input.decision === 'accept') {
    if (isBlockedByPeer) {
      throw new AppError(403, 'USER_BLOCKED', 'Este usuario bloqueou interacoes.');
    }
    const existing = myFriends.find((f) => f.friend_id === input.friend_user_id);
    if (!existing || existing.status !== 'pending' || existing.presence_activity === 'Solicitacao enviada') {
      throw new AppError(
        400,
        'CANNOT_SELF_ACCEPT_OUTGOING',
        'Apenas o destinatario do pedido de amizade pode aceitar a solicitacao.',
      );
    }
  }

  const peerProfile = await repo.findProfileByUserId(input.friend_user_id);
  const myProfile = await repo.findProfileByUserId(userId);
  const status = input.decision === 'block' ? ('blocked' as const) : ('accepted' as const);

  await repo.addFriendship({
    user_id: userId,
    friend_id: input.friend_user_id,
    friend_username: peerProfile?.username ?? '',
    friend_display_name: peerProfile?.display_name ?? '',
    status,
    presence_status: 'online',
    presence_activity: status === 'blocked' ? 'Bloqueado' : 'Aliado Confirmado',
    updated_at: nowIso,
  });

  if (status === 'accepted') {
    await repo.addFriendship({
      user_id: input.friend_user_id,
      friend_id: userId,
      friend_username: myProfile?.username ?? '',
      friend_display_name: myProfile?.display_name ?? '',
      status: 'accepted',
      presence_status: 'online',
      presence_activity: 'Aliado Confirmado',
      updated_at: nowIso,
    });
  } else {
    const peerHadBlocked = peerFriends.some((f) => f.friend_id === userId && f.status === 'blocked');
    if (!peerHadBlocked) {
      await repo.removeFriendship(input.friend_user_id, userId);
    }
  }

  const friends = await repo.listFriendships(userId);
  return { ok: true, status, friends };
}

export async function listDmMessagesUseCase(
  userId: string,
  input: z.infer<typeof dmListMessagesSchema>,
  repo: IArcanaRepository,
) {
  const peerFriends = await repo.listFriendships(input.peer_user_id);
  if (peerFriends.some((f) => f.friend_id === userId && f.status === 'blocked')) {
    throw new AppError(403, 'USER_BLOCKED_DM', 'Este usuario bloqueou mensagens diretas de voce.');
  }
  const channelId = buildDmChannelId(userId, input.peer_user_id);
  const messages = await repo.listChatMessages(channelId);
  return { ok: true, channel_id: channelId, peer_user_id: input.peer_user_id, messages };
}

export async function sendDmMessageUseCase(
  userId: string,
  userRole: string,
  input: z.infer<typeof dmSendMessageSchema>,
  repo: IArcanaRepository,
) {
  if (input.peer_user_id === userId) {
    throw new AppError(400, 'SELF_DM_INVALID', 'Nao e possivel abrir DM consigo mesmo.');
  }
  const [peer, peerFriends, peerProfile, senderProfile] = await Promise.all([
    repo.findUserById(input.peer_user_id),
    repo.listFriendships(input.peer_user_id),
    repo.findProfileByUserId(input.peer_user_id),
    repo.findProfileByUserId(userId),
  ]);
  if (!peer) throw new AppError(404, 'USER_NOT_FOUND', 'Destinatario nao localizado.');

  const isBlocked = peerFriends.some((f) => f.friend_id === userId && f.status === 'blocked');
  if (isBlocked) {
    throw new AppError(403, 'USER_BLOCKED_DM', 'Este usuario bloqueou mensagens diretas de voce.');
  }

  const peerPrivacy = extractPrivacyFromContactsJson(peerProfile?.contacts_json ?? '{}');
  if (peerPrivacy.dm_privacy === 'friends') {
    const isFriend = peerFriends.some((f) => f.friend_id === userId && f.status === 'accepted');
    if (!isFriend) {
      throw new AppError(403, 'DM_FRIENDS_ONLY', 'Este aventureiro aceita DMs apenas de aliados confirmados.');
    }
  } else if (peerPrivacy.dm_privacy === 'table_only') {
    const [myMems, peerMems] = await Promise.all([
      repo.listCampaignMembershipsByUser(userId),
      repo.listCampaignMembershipsByUser(input.peer_user_id),
    ]);
    const myActive = new Set(myMems.filter((m) => m.status === 'active').map((m) => m.campaign_id));
    const hasSharedTable = peerMems.some((m) => m.status === 'active' && myActive.has(m.campaign_id));
    if (!hasSharedTable) {
      throw new AppError(403, 'DM_TABLE_ONLY', 'Este aventureiro aceita DMs apenas de colegas da mesma mesa.');
    }
  }

  const senderHandle = senderProfile ? `@${senderProfile.username}` : '@heroi';
  const channelId = buildDmChannelId(userId, input.peer_user_id);

  const roll = input.roll_expression?.trim()
    ? executeUniversalRoll({ expression: input.roll_expression.trim(), label: 'ROLAGEM PRIVADA (DM)' })
    : null;

  const cleanContent = sanitizeText(input.content, 600);
  const message = {
    id: generateId('dm'),
    channel_id: channelId,
    sender_id: userId,
    sender_handle: senderHandle,
    sender_role: userRole,
    content: cleanContent,
    reply_to_id: null,
    reply_preview: null,
    dice_roll_json: roll ? JSON.stringify(roll) : null,
    created_at: new Date().toISOString(),
  };

  await repo.createChatMessage(message);

  await repo.createNotification({
    id: generateId('not'),
    user_id: input.peer_user_id,
    category: 'social',
    title: `DM de ${senderHandle}`,
    body: cleanContent.slice(0, 80),
    action_payload_json: JSON.stringify({ dm_peer_id: userId }),
    is_read: 0,
    created_at: new Date().toISOString(),
  });

  return { ok: true, channel_id: channelId, message, dice_roll: roll };
}

export async function upsertCharacterUseCase(
  userId: string,
  input: z.infer<typeof charactersUpsertSchema>,
  repo: IArcanaRepository,
) {
  const campaign = await repo.findCampaignById(input.campaign_id);
  if (!campaign) {
    throw new AppError(
      404,
      'CAMPAIGN_NOT_FOUND',
      'Campanha obrigatoria para criar ou editar uma ficha de personagem.',
    );
  }
  const membership = await repo.findCampaignMember(campaign.id, userId);
  const isOwner = campaign.owner_id === userId;
  if (!isOwner && (!membership || membership.status !== 'active')) {
    throw new AppError(
      403,
      'CHARACTER_REQUIRES_ACTIVE_CAMPAIGN',
      'Personagens nao podem ser criados fora de uma mesa. Aguarde a aprovacao do Mestre.',
    );
  }

  // Regra Rígida: no máximo 1 personagem por jogador por campanha
  const existingChar = await repo.findCharacterByUserAndCampaign(userId, campaign.id);
  if (existingChar && input.id && input.id.trim() !== existingChar.id) {
    throw new AppError(
      409,
      'CHARACTER_LIMIT_PER_CAMPAIGN',
      `Limite atingido: Voce ja possui "${existingChar.name}" vinculado a esta campanha (maximo 1 personagem por mesa).`,
    );
  }
  const targetId = existingChar?.id ?? (input.id?.trim() || generateId('chr'));

  const existingSystems = await repo.listSystems();
  const safeSystemId = existingSystems.some((s) => s.id === input.system_id)
    ? input.system_id
    : 'sys_universal';

  const nowIso = new Date().toISOString();
  const clampedHp = Math.min(input.hp_current, input.hp_max);
  const clampedAnima = Math.min(input.anima_current, input.anima_max);
  const character = {
    id: targetId,
    user_id: userId,
    campaign_id: campaign.id,
    name: sanitizeText(input.name, 60),
    title: sanitizeText(input.title, 60),
    system_id: safeSystemId,
    level: input.level,
    attributes_json: JSON.stringify({
      corpo: input.corpo,
      mente: input.mente,
      espirito: input.espirito,
      ...(input.custom_data?.attributes as Record<string, unknown> | undefined ?? {}),
    }),
    slots_json: JSON.stringify(input.slots.map((s) => sanitizeText(s, 120))),
    statuses_json: JSON.stringify({
      ...(input.custom_data ?? {}),
      hp_current: clampedHp,
      hp_max: input.hp_max,
      anima_current: clampedAnima,
      anima_max: input.anima_max,
      exhaustion: input.exhaustion,
    }),
    updated_at: nowIso,
  };

  await repo.upsertCharacter(character);
  return { ok: true, character };
}
