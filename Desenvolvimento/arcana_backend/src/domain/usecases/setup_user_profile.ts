import type { z } from 'zod';
import type { IArcanaRepository } from '../../data/interfaces';
import { AppError } from '../../middlewares/error_handler';
import type { profileSetupSchema } from '../../schemas/sync_schemas';
import type { Env, UserRole } from '../../types/env';
import { calculateAgeUtc } from '../../utils/crypto_jwt';
import { sanitizeText } from '../../utils/sanitize';

export interface UserPrivacySettings {
  dm_privacy: 'everyone' | 'friends' | 'table_only';
  showcase_privacy: 'public' | 'friends' | 'private';
  allow_private_campaign_discovery: boolean;
}

const DEFAULT_PRIVACY: UserPrivacySettings = {
  dm_privacy: 'everyone',
  showcase_privacy: 'public',
  allow_private_campaign_discovery: true,
};

/**
 * Extrai configurações de privacidade persistidas de forma retrocompatível em `contacts_json`.
 */
export function extractPrivacyFromContactsJson(contactsJson: string): UserPrivacySettings {
  try {
    const parsed = JSON.parse(contactsJson || '{}') as Record<string, unknown>;
    const raw = (parsed._privacy ?? {}) as Record<string, unknown>;
    const dm =
      raw.dm_privacy === 'friends' || raw.dm_privacy === 'table_only'
        ? raw.dm_privacy
        : 'everyone';
    const showcase =
      raw.showcase_privacy === 'friends' || raw.showcase_privacy === 'private'
        ? raw.showcase_privacy
        : 'public';
    const allowPrivateDiscovery =
      typeof raw.allow_private_campaign_discovery === 'boolean'
        ? raw.allow_private_campaign_discovery
        : true;
    return {
      dm_privacy: dm,
      showcase_privacy: showcase,
      allow_private_campaign_discovery: allowPrivateDiscovery,
    };
  } catch {
    return { ...DEFAULT_PRIVACY };
  }
}

/**
 * Remove metadados internos (`_privacy`) antes de retornar contatos sociais a outros usuários.
 */
export function stripPrivateMetaFromContactsJson(contactsJson: string): string {
  try {
    const parsed = JSON.parse(contactsJson || '{}') as Record<string, unknown>;
    if ('_privacy' in parsed) {
      delete parsed._privacy;
    }
    return JSON.stringify(parsed);
  } catch {
    return '{}';
  }
}

type ProfileSetupInput = z.infer<typeof profileSetupSchema>;

/**
 * Configura perfil social (@username único, nome, data de nascimento LGPD, bio, avatar e 7+ contatos sociais).
 * NUNCA altera `users.role`: promoção de cargo é exclusiva do Painel Admin / Superadmin.
 */
export async function setupUserProfile(
  userId: string,
  input: ProfileSetupInput,
  repo: IArcanaRepository,
  env?: Env,
) {
  const [existingProfile, user] = await Promise.all([
    repo.findProfileByUserId(userId),
    repo.findUserById(userId),
  ]);
  if (!existingProfile || !user) {
    throw new AppError(404, 'PROFILE_NOT_FOUND', 'Perfil do usuario nao localizado.');
  }

  const minAge = Number.parseInt(env?.MIN_AGE_YEARS ?? '16', 10) || 16;
  const effectiveBirthDate = input.birth_date ?? user.birth_date;
  if (!effectiveBirthDate) {
    throw new AppError(
      400,
      'INVALID_BIRTH_DATE',
      'Data de nascimento obrigatoria para validacao LGPD.',
    );
  }
  const age = calculateAgeUtc(effectiveBirthDate);
  if (age < 0) {
    throw new AppError(400, 'INVALID_BIRTH_DATE', 'Data de nascimento invalida.');
  }
  if (age < minAge) {
    throw new AppError(
      403,
      'AGE_RESTRICTED',
      `Acesso bloqueado: e obrigatorio ter no minimo ${minAge} anos conforme diretrizes LGPD.`,
    );
  }
  if (input.birth_date) {
    await repo.updateUserBirthDate(userId, input.birth_date);
  }

  const collision = await repo.findProfileByUsername(input.username);
  if (collision && collision.user_id !== userId) {
    throw new AppError(
      409,
      'USERNAME_TAKEN',
      `O identificador @${input.username} ja esta em uso na Taverna.`,
    );
  }

  const currentPrivacy = extractPrivacyFromContactsJson(existingProfile.contacts_json ?? '{}');
  let prevContacts: Record<string, unknown> = {};
  try {
    prevContacts = JSON.parse(existingProfile.contacts_json ?? '{}') as Record<string, unknown>;
  } catch {
    prevContacts = {};
  }

  const allowedKeys = [
    'discord',
    'twitch',
    'youtube',
    'steam',
    'instagram',
    'x_twitter',
    'reddit',
    'whatsapp',
  ] as const;

  const nextContacts: Record<string, unknown> = {};
  if (input.contacts) {
    for (const k of allowedKeys) {
      const val = sanitizeText(input.contacts[k] ?? '', 80);
      if (val) nextContacts[k] = val;
    }
  } else {
    for (const k of allowedKeys) {
      const prevVal = prevContacts[k];
      if (typeof prevVal === 'string' && prevVal.trim()) {
        nextContacts[k] = prevVal.trim();
      }
    }
  }

  const nextPrivacy: UserPrivacySettings = {
    dm_privacy: input.dm_privacy ?? currentPrivacy.dm_privacy,
    showcase_privacy: input.showcase_privacy ?? currentPrivacy.showcase_privacy,
    allow_private_campaign_discovery:
      input.allow_private_campaign_discovery ?? currentPrivacy.allow_private_campaign_discovery,
  };
  nextContacts._privacy = nextPrivacy;

  const updated = {
    ...existingProfile,
    username: input.username,
    display_name: sanitizeText(input.display_name, 60),
    bio: sanitizeText(input.bio, 500),
    avatar_icon: input.avatar_icon ?? existingProfile.avatar_icon,
    contacts_json: JSON.stringify(nextContacts),
    theme_preference: input.theme_preference ?? existingProfile.theme_preference,
    font_scale: input.font_scale ?? existingProfile.font_scale,
    onboarding_completed: 1,
    updated_at: new Date().toISOString(),
  };

  await repo.updateProfile(updated);
  const currentRole: UserRole = user.role;
  return { ok: true, profile: updated, privacy: nextPrivacy, role: currentRole };
}
