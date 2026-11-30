import type { z } from 'zod';
import type { IArcanaRepository } from '../../data/interfaces';
import { assertRole } from '../../middlewares/auth_middleware';
import { AppError } from '../../middlewares/error_handler';
import type {
  compendiumQuerySchema,
  compendiumUpsertSchema,
  systemsCreateSchema,
  systemsListSchema,
} from '../../schemas/sync_schemas';
import type { AuthenticatedUser, CompendiumCategory } from '../../types/env';
import { generateId } from '../../utils/crypto_jwt';
import { sanitizeText } from '../../utils/sanitize';
import { mergeCompendiumDelta, parseDiceRange } from './universal_rpg_engine';

const ALL_UNIVERSAL_CATEGORIES: CompendiumCategory[] = [
  'itens',
  'equipamentos',
  'seres',
  'poderes',
  'pistas',
];

export async function listSystemsUseCase(
  userId: string,
  input: z.infer<typeof systemsListSchema>,
  repo: IArcanaRepository,
) {
  const [all, favorites] = await Promise.all([
    repo.listSystems(),
    repo.listFavoriteSystemIds(userId),
  ]);
  const query = input.search?.trim().toLowerCase() ?? '';
  const systems = all.filter((sys) => {
    if (input.segment === 'meus') {
      if (sys.author_id !== userId && !favorites.includes(sys.id)) return false;
    } else if (input.segment !== 'todos' && sys.category_type !== input.segment) {
      return false;
    }
    if (query) {
      const hay = `${sys.name} ${sys.description}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
  return { ok: true, systems, favorite_ids: favorites };
}

export async function toggleFavoriteSystemUseCase(
  userId: string,
  systemId: string,
  repo: IArcanaRepository,
) {
  const favoriteIds = await repo.toggleFavoriteSystem(userId, systemId);
  return { ok: true, favorite_ids: favoriteIds };
}

export async function createSystemUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof systemsCreateSchema>,
  repo: IArcanaRepository,
) {
  // Criação de sistemas é gratuita no ArcanaVTT (funções pagas/keys desativadas),
  // restrita a Mestres, Admins e Superadmins.
  assertRole(authUser.role, ['mestre', 'admin', 'superadmin']);
  const isPlatformAdmin = authUser.role === 'admin' || authUser.role === 'superadmin';

  if (!isPlatformAdmin) {
    const ownedCount = await repo.countSystemsByAuthor(authUser.userId);
    if (ownedCount >= 15) {
      throw new AppError(
        409,
        'SYSTEM_LIMIT_REACHED',
        'Limite de 15 sistemas proprios atingido para esta conta.',
      );
    }
  }

  const nowIso = new Date().toISOString();
  const isOfficialFlag = isPlatformAdmin && input.is_official ? 1 : 0;
  const system = {
    id: generateId('sys'),
    author_id: authUser.userId,
    name: sanitizeText(input.name, 80),
    version: sanitizeText(input.version, 20),
    category_type: isOfficialFlag ? ('oficiais' as const) : ('proprios' as const),
    dice_engine: sanitizeText(input.dice_engine, 32),
    description: sanitizeText(input.description, 500),
    rules_json: JSON.stringify({
      attributes: input.attributes.map((a) => sanitizeText(a, 30)),
      ...(input.rules_config ?? {}),
    }),
    downloads_count: 1,
    rating: 5.0,
    is_official: isOfficialFlag,
    created_at: nowIso,
  };
  await repo.createSystem(system);
  return { ok: true, system };
}

/**
 * Consulta compêndio do sistema aplicando RoleGate (zero vazamento de itens/blocos ocultos)
 * e Ocultação Automática de Categorias Vazias.
 */
export async function queryCompendiumUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof compendiumQuerySchema>,
  repo: IArcanaRepository,
) {
  const [allItems, allSystems, memberships] = await Promise.all([
    repo.listCompendiumBySystem(input.system_id),
    repo.listSystems(),
    repo.listCampaignMembershipsByUser(authUser.userId),
  ]);

  const systemRecord = allSystems.find((s) => s.id === input.system_id);
  const isPlatformAdmin = authUser.role === 'admin' || authUser.role === 'superadmin';
  const isSystemAuthor = systemRecord?.author_id === authUser.userId;
  const masterCampaignIds = new Set(
    memberships
      .filter(
        (m) =>
          m.status === 'active' &&
          (m.table_role === 'mestre' || m.table_role === 'assistente_mestre'),
      )
      .map((m) => m.campaign_id),
  );
  const requestedCampaignPrivilege = Boolean(
    input.campaign_id && masterCampaignIds.has(input.campaign_id),
  );

  const visibleItems = allItems
    .map((item) => {
      let props: Record<string, unknown> = {};
      try {
        props = JSON.parse(item.properties_json) as Record<string, unknown>;
      } catch {
        props = {};
      }
      const isAuthor = props.author_id === authUser.userId;
      const isCampaignMaster = Boolean(
        item.campaign_id && masterCampaignIds.has(item.campaign_id),
      );
      const canSeeHidden =
        isPlatformAdmin ||
        isSystemAuthor ||
        isAuthor ||
        isCampaignMaster ||
        requestedCampaignPrivilege;

      if (props.is_all_hidden === true && !canSeeHidden) {
        return null;
      }

      if (!canSeeHidden && props.blocks && typeof props.blocks === 'object') {
        const safeBlocks: Record<string, unknown> = {};
        for (const [k, rawB] of Object.entries(props.blocks as Record<string, unknown>)) {
          const b = (rawB ?? {}) as Record<string, unknown>;
          if (b.is_visible === false || b.gm_only === true || b.role_gate === 'mestre') {
            continue;
          }
          safeBlocks[k] = b;
        }
        return {
          ...item,
          properties_json: JSON.stringify({ ...props, blocks: safeBlocks }),
        };
      }

      return item;
    })
    .filter((i): i is NonNullable<typeof i> => i !== null);

  const counts: Record<CompendiumCategory, number> = {
    itens: 0,
    equipamentos: 0,
    seres: 0,
    poderes: 0,
    pistas: 0,
  };

  for (const item of visibleItems) {
    counts[item.category] += 1;
  }

  const visibleCategories = ALL_UNIVERSAL_CATEGORIES.filter((cat) => counts[cat] > 0);

  const query = input.search?.trim().toLowerCase() ?? '';
  const filteredItems = visibleItems.filter((item) => {
    if (input.category && item.category !== input.category) return false;
    if (query) {
      const hay = `${item.name} ${item.description}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  return {
    ok: true,
    system_id: input.system_id,
    visible_categories: visibleCategories,
    category_counts: counts,
    items: filteredItems,
  };
}

/**
 * Cria ou edita item do Compêndio com validação RBAC, Herança Delta, Blocos RoleGate, Parser {min, max} e limite de 100/categoria.
 */
export async function upsertCompendiumItemUseCase(
  authUser: AuthenticatedUser,
  input: z.infer<typeof compendiumUpsertSchema>,
  repo: IArcanaRepository,
) {
  const isPlatformAdmin = authUser.role === 'admin' || authUser.role === 'superadmin';
  if (input.campaign_id) {
    const campaign = await repo.findCampaignById(input.campaign_id);
    if (!campaign) {
      throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campanha vinculada nao encontrada.');
    }
    const member = await repo.findCampaignMember(campaign.id, authUser.userId);
    const canManageCampaignHomebrew =
      campaign.owner_id === authUser.userId ||
      (member?.status === 'active' && member.table_role === 'assistente_mestre') ||
      isPlatformAdmin;
    if (!canManageCampaignHomebrew) {
      throw new AppError(
        403,
        'FORBIDDEN_TABLE_MASTER',
        'Apenas o Mestre ou Assistente desta campanha pode editar homebrews vinculados a mesa.',
      );
    }
  } else {
    assertRole(authUser.role, ['mestre', 'admin', 'superadmin']);
  }

  const existingForSystem = await repo.listCompendiumBySystem(input.system_id);
  const existingItem = input.id
    ? existingForSystem.find((i) => i.id === input.id) ??
      (await repo.findCompendiumItemById(input.id))
    : undefined;
  if (existingItem) {
    if (existingItem.system_id !== input.system_id) {
      throw new AppError(
        403,
        'FORBIDDEN_CROSS_SYSTEM',
        'Nao e permitido mover homebrew entre sistemas diferentes.',
      );
    }
    let prevProps: Record<string, unknown> = {};
    try {
      prevProps = JSON.parse(existingItem.properties_json) as Record<string, unknown>;
    } catch {
      prevProps = {};
    }
    if (prevProps.author_id && prevProps.author_id !== authUser.userId && !isPlatformAdmin) {
      throw new AppError(
        403,
        'FORBIDDEN_HOMEBREW_OWNER',
        'Apenas o autor original ou Administrador pode editar este item do Compendio.',
      );
    }
  }

  const isUpdate = Boolean(existingItem);
  const categoryCount = existingForSystem.filter((i) => i.category === input.category).length;
  if (!isUpdate && categoryCount >= 100) {
    throw new AppError(
      409,
      'COMPENDIUM_CATEGORY_LIMIT',
      `Limite maximo rigido de 100 homebrews na categoria ${input.category} atingido.`,
    );
  }

  let parentProps: Record<string, unknown> = {};
  if (input.parent_id) {
    const parent = await repo.findCompendiumItemById(input.parent_id);
    if (parent) {
      try {
        parentProps = JSON.parse(parent.properties_json) as Record<string, unknown>;
      } catch {
        parentProps = {};
      }
    }
  }

  const enrichedBlocks: Record<string, Record<string, unknown>> = {};
  for (const [k, rawBlock] of Object.entries(input.blocks)) {
    const b = { ...rawBlock };
    if (typeof b.dice_formula === 'string' && b.dice_formula.trim().length > 0) {
      b.parsed_range = parseDiceRange(b.dice_formula);
    }
    enrichedBlocks[k] = b;
  }

  const baseProps = {
    author_id: authUser.userId,
    parent_id: input.parent_id ?? null,
    is_all_hidden: input.is_all_hidden,
    base_asset_id: sanitizeText(input.base_asset_id, 60),
    equip_slot: input.equip_slot ? sanitizeText(input.equip_slot, 40) : null,
    blocks: enrichedBlocks,
    delta_changes: input.delta_changes ?? null,
  };

  const finalProps = input.parent_id
    ? mergeCompendiumDelta(parentProps, baseProps)
    : baseProps;

  const item = {
    id: input.id && input.id.trim().length > 0 ? input.id.trim() : generateId('cmpi'),
    system_id: input.system_id,
    campaign_id: input.campaign_id ?? null,
    category: input.category,
    name: sanitizeText(input.name, 80),
    rarity: sanitizeText(input.rarity, 40),
    slots_weight: input.slots_weight,
    description: sanitizeText(input.description, 600),
    properties_json: JSON.stringify(finalProps),
    created_at: existingItem?.created_at ?? new Date().toISOString(),
  };

  await repo.upsertCompendiumItem(item);
  return { ok: true, item };
}
