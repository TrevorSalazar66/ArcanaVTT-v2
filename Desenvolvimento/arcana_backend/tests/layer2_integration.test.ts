import { describe, expect, it } from 'vitest';
import { InMemoryArcanaRepository } from '../src/data/in_memory_repository';
import {
  auditDmsSuperadminUseCase,
  generateSystemCreationKeyUseCase,
  moderateReportUseCase,
  unbanDeviceAdminUseCase,
  updateUserRoleAdminUseCase,
} from '../src/domain/usecases/admin_governance';
import { authenticateGoogleOAuth } from '../src/domain/usecases/authenticate_google_oauth';
import {
  applyToCampaignUseCase,
  createCampaignUseCase,
  deleteCampaignSceneUseCase,
  listCampaignsUseCase,
  manageCampaignMemberUseCase,
  quickJoinCampaignUseCase,
  triggerSceneActionUseCase,
  unbanPlayerFromGmUseCase,
  updateCampaignSettingsUseCase,
  upsertCampaignSceneUseCase,
} from '../src/domain/usecases/manage_campaigns';
import {
  clearChatChannelUseCase,
  createForumTopicUseCase,
  deleteChatMessageUseCase,
  sendChatMessageUseCase,
  upvoteForumTopicUseCase,
} from '../src/domain/usecases/manage_communities';
import {
  addFriendUseCase,
  getSocialProfileUseCase,
  respondFriendUseCase,
  sendDmMessageUseCase,
  upsertCharacterUseCase,
} from '../src/domain/usecases/manage_social';
import { createSystemUseCase, listSystemsUseCase, upsertCompendiumItemUseCase } from '../src/domain/usecases/manage_systems';
import { setupUserProfile } from '../src/domain/usecases/setup_user_profile';
import { submitUniversalReportUseCase } from '../src/domain/usecases/submit_universal_report';

describe('Layer 2 — Integration Tests: Banco, Zero-Seed, Privacidade, Colegiado Admin & Motor Universal', () => {
  it('inicia com catalogo de sistemas zero (sem AlphaD6 hardcoded) e bloqueia < 16 anos', async () => {
    const repo = new InMemoryArcanaRepository();

    await expect(
      authenticateGoogleOAuth(
        {
          action: 'oauth_google',
          google_sub: 'sub_minor',
          email: 'minor@example.com',
          display_name: 'Menor',
          birth_date: '2016-01-01',
          device_fingerprint: 'fp_minor',
          trust_device: true,
        },
        repo,
      ),
    ).rejects.toThrowError(/minimo 16 anos/i);

    const first = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sub_super',
        email: 'fundador@arcanavtt.com',
        display_name: 'Fundador',
        birth_date: '1994-05-10',
        device_fingerprint: 'fp_super',
        trust_device: true,
      },
      repo,
    );
    expect(first.user.role).toBe('superadmin');
    expect(first.trusted_device_days).toBe(15);

    const sysList = await listSystemsUseCase(
      first.user.id,
      { action: 'systems.list', segment: 'todos' },
      repo,
    );
    expect(sysList.systems).toHaveLength(0);
  });

  it('permite forja gratuita de sistema por Mestre, desativa Key paga, aplica heranca delta, 1 ficha/mesa e Ban por Mestre', async () => {
    const repo = new InMemoryArcanaRepository();

    const superAuth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sub_sa',
        email: 'sa@arcana.gg',
        display_name: 'Superadmin',
        birth_date: '1992-01-01',
        device_fingerprint: 'fp_sa',
        trust_device: true,
      },
      repo,
    );

    const gmAuth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sub_gm',
        email: 'mestre@arcana.gg',
        display_name: 'Mestre',
        birth_date: '1995-02-02',
        device_fingerprint: 'fp_gm',
        trust_device: true,
      },
      repo,
    );
    expect(gmAuth.user.role).toBe('jogador');

    await updateUserRoleAdminUseCase(
      {
        userId: superAuth.user.id,
        email: superAuth.user.email,
        role: 'superadmin',
        jti: 'jti_sa',
        deviceFingerprint: 'fp_sa',
        onboardingCompleted: 1,
      },
      { action: 'admin.update_role', target_user_id: gmAuth.user.id, role: 'mestre' },
      repo,
    );

    const playerAuth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sub_pl',
        email: 'jogador.privado@gmail.com',
        display_name: 'Jogador',
        birth_date: '1998-03-03',
        device_fingerprint: 'fp_pl',
        trust_device: true,
      },
      repo,
    );

    await setupUserProfile(
      gmAuth.user.id,
      {
        action: 'profile.setup',
        username: 'mestre_guia',
        display_name: 'Mestre Guia',
        bio: 'Narrador',
        contacts: { discord: 'mestre#0001', youtube: '@mestretaverna' },
      },
      repo,
    );
    await setupUserProfile(
      playerAuth.user.id,
      {
        action: 'profile.setup',
        username: 'kael_arqueiro',
        display_name: 'Kael',
        bio: 'Explorador',
      },
      repo,
    );

    // O Perfil Social nunca deve expor o e-mail Google privado do usuario
    const socialView = await getSocialProfileUseCase(
      gmAuth.user.id,
      { action: 'social.get_profile', user_id: playerAuth.user.id },
      repo,
    );
    expect((socialView.profile as Record<string, unknown>).email).toBeUndefined();
    expect(socialView.profile.oauth_verified).toBe(true);

    // Funcao paga de Keys desativada e jogador comum nao pode criar sistema
    await expect(
      generateSystemCreationKeyUseCase(
        {
          userId: superAuth.user.id,
          email: superAuth.user.email,
          role: 'superadmin',
          jti: 'jti_sa',
          deviceFingerprint: 'fp_sa',
          onboardingCompleted: 1,
        },
        gmAuth.user.id,
        repo,
      ),
    ).rejects.toThrowError(/desativada/i);

    await expect(
      createSystemUseCase(
        {
          userId: playerAuth.user.id,
          email: playerAuth.user.email,
          role: 'jogador',
          jti: 'jti_pl',
          deviceFingerprint: 'fp_pl',
          onboardingCompleted: 1,
        },
        {
          action: 'systems.create',
          name: 'Daggerheart Custom',
          version: 'v1.0',
          dice_engine: '2d12',
          description: 'Sistema dual hope and fear customizado.',
          attributes: ['Agilidade', 'Forca', 'Instinto'],
          is_official: false,
        },
        repo,
      ),
    ).rejects.toThrowError(/Permissao insuficiente/i);

    const sysRes = await createSystemUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      {
        action: 'systems.create',
        name: 'Motor Arcano 2d12',
        version: 'v1.0',
        dice_engine: '2d12',
        description: 'Sistema dinamico com Hope & Fear.',
        attributes: ['Coragem', 'Astucia'],
        is_official: false,
      },
      repo,
    );
    expect(sysRes.system.name).toBe('Motor Arcano 2d12');

    // Compendio Delta + RoleGate
    const swordBase = await upsertCompendiumItemUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      {
        action: 'compendium.upsert',
        system_id: sysRes.system.id,
        category: 'equipamentos',
        name: 'Espada Longa',
        rarity: 'Comum',
        slots_weight: 2,
        description: 'Lamina padrao de aco.',
        is_all_hidden: false,
        base_asset_id: 'swords',
        blocks: {
          ataque: { label: 'Corte', dice_formula: '1d8+2', is_visible: true },
        },
      },
      repo,
    );
    const props = JSON.parse(swordBase.item.properties_json) as Record<string, Record<string, unknown>>;
    expect((props.blocks!.ataque as Record<string, unknown>).parsed_range).toEqual({ min: 3, max: 10 });

    // Campanha + Entrada + 1 Ficha por Jogador + Cenas/Gatilhos + Banimento pelo Mestre
    const cmpRes = await createCampaignUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      {
        action: 'campaigns.create',
        title: 'Vales de Cinza',
        synopsis: 'Exploracao tatica e investigacao em ruinas.',
        system_id: sysRes.system.id,
        mode: 'ao_vivo',
        schedule_text: 'Sabado 20h',
        max_slots: 5,
        visibility: 'publica',
        icon_name: 'swords',
        banner_preset: 'cidadela_obsidiana',
        age_rating: '16+',
        tags: ['Investigacao', 'Fantasia'],
      },
      repo,
    );

    await applyToCampaignUseCase(
      playerAuth.user.id,
      {
        action: 'campaigns.apply',
        campaign_id: cmpRes.campaign.id,
        pitch: 'Sou explorador assiduo e pontual.',
      },
      repo,
    );

    await manageCampaignMemberUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      {
        action: 'campaigns.manage_member',
        campaign_id: cmpRes.campaign.id,
        target_user_id: playerAuth.user.id,
        status: 'active',
      },
      repo,
    );

    const firstChar = await upsertCharacterUseCase(
      playerAuth.user.id,
      {
        action: 'characters.upsert',
        campaign_id: cmpRes.campaign.id,
        name: 'Kaelen',
        title: 'Rastreador',
        system_id: sysRes.system.id,
        level: 2,
        corpo: 3,
        mente: 2,
        espirito: 2,
        hp_current: 22,
        hp_max: 22,
        anima_current: 10,
        anima_max: 10,
        exhaustion: 0,
        slots: ['Arco Longo'],
      },
      repo,
    );

    await expect(
      upsertCharacterUseCase(
        playerAuth.user.id,
        {
          action: 'characters.upsert',
          id: 'chr_tentativa_extra',
          campaign_id: cmpRes.campaign.id,
          name: 'Segundo Heroi',
          title: 'Clerigo',
          system_id: sysRes.system.id,
          level: 1,
          corpo: 1,
          mente: 3,
          espirito: 3,
          hp_current: 16,
          hp_max: 16,
          anima_current: 12,
          anima_max: 12,
          exhaustion: 0,
          slots: [],
        },
        repo,
      ),
    ).rejects.toThrowError(/maximo 1 personagem por mesa/i);
    expect(firstChar.character.id).toBeTruthy();

    // Gatilho No-Code [QUANDO]->[SE]->[ENTÃO] concedendo item na ficha do jogador
    const scnRes = await upsertCampaignSceneUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      {
        action: 'scenes.upsert',
        campaign_id: cmpRes.campaign.id,
        name: 'Portao do Cofre',
        description: 'Entrada secreta',
        model_type: 'password',
        is_active: true,
        max_players: 5,
        model_data: { digits: 4 },
        rules_data: [
          {
            trigger: { type: 'password_solved' },
            conditions: [{ type: 'attribute_gte', attribute: 'mente', value: 2 }],
            effects: [
              { type: 'show_toast', params: { message: 'Cofre aberto!' } },
              { type: 'award_item', params: { item_name: 'Chave de Obsidiana' } },
            ],
          },
        ],
        state_data: {},
      },
      repo,
    );

    const trigRes = await triggerSceneActionUseCase(
      {
        userId: playerAuth.user.id,
        email: playerAuth.user.email,
        role: 'jogador',
        jti: 'jti_pl',
        deviceFingerprint: 'fp_pl',
        onboardingCompleted: 1,
      },
      {
        action: 'scenes.trigger',
        campaign_id: cmpRes.campaign.id,
        scene_id: scnRes.scene.id,
        trigger_type: 'password_solved',
        params: {},
      },
      repo,
    );
    expect(trigRes.toasts).toContain('Cofre aberto!');
    const updatedChar = await repo.findCharacterByUserAndCampaign(
      playerAuth.user.id,
      cmpRes.campaign.id,
    );
    expect(JSON.parse(updatedChar!.slots_json)).toContain('Chave de Obsidiana');

    // Master-Level Ban: bane jogador do Mestre em todas as suas campanhas e depois desbane
    await manageCampaignMemberUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      {
        action: 'campaigns.manage_member',
        campaign_id: cmpRes.campaign.id,
        target_user_id: playerAuth.user.id,
        status: 'banned',
        ban_reason: 'Metagame abusivo',
      },
      repo,
    );

    await expect(
      applyToCampaignUseCase(
        playerAuth.user.id,
        { action: 'campaigns.apply', campaign_id: cmpRes.campaign.id, pitch: 'Desculpa!' },
        repo,
      ),
    ).rejects.toThrowError(/banido pelo Mestre/i);

    await unbanPlayerFromGmUseCase(
      {
        userId: gmAuth.user.id,
        email: gmAuth.user.email,
        role: 'mestre',
        jti: 'jti_gm',
        deviceFingerprint: 'fp_gm',
        onboardingCompleted: 1,
      },
      playerAuth.user.id,
      repo,
    );
    expect(await repo.isPlayerBannedByGM(gmAuth.user.id, playerAuth.user.id)).toBe(false);
  });

  it('executa DM privada 1-a-1 com bloqueio, auditoria Superadmin e Votacao Colegiada de 3 Admins', async () => {
    const repo = new InMemoryArcanaRepository();
    const superAuth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sa2',
        email: 'sa2@arcana.gg',
        display_name: 'Super',
        birth_date: '1990-01-01',
        device_fingerprint: 'fp_sa2',
        trust_device: true,
      },
      repo,
    );
    const saUser = {
      userId: superAuth.user.id,
      email: superAuth.user.email,
      role: 'superadmin' as const,
      jti: 'jti_sa2',
      deviceFingerprint: 'fp_sa2',
      onboardingCompleted: 1,
    };

    const admins: Array<{ userId: string; email: string; role: 'admin'; jti: string; deviceFingerprint: string; onboardingCompleted: number }> = [];
    for (let i = 1; i <= 3; i += 1) {
      const a = await authenticateGoogleOAuth(
        {
          action: 'oauth_google',
          google_sub: `adm_${i}`,
          email: `adm${i}@arcana.gg`,
          display_name: `Admin ${i}`,
          birth_date: '1991-01-01',
          device_fingerprint: `fp_adm_${i}`,
          trust_device: true,
        },
        repo,
      );
      await updateUserRoleAdminUseCase(
        saUser,
        { action: 'admin.update_role', target_user_id: a.user.id, role: 'admin' },
        repo,
      );
      admins.push({
        userId: a.user.id,
        email: a.user.email,
        role: 'admin',
        jti: `jti_adm_${i}`,
        deviceFingerprint: `fp_adm_${i}`,
        onboardingCompleted: 1,
      });
    }

    const trollAuth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'troll_1',
        email: 'troll@arcana.gg',
        display_name: 'Troll',
        birth_date: '1999-01-01',
        device_fingerprint: 'fp_troll_dev',
        trust_device: true,
      },
      repo,
    );
    await setupUserProfile(
      trollAuth.user.id,
      { action: 'profile.setup', username: 'troll_x', display_name: 'Troll X', bio: '' },
      repo,
    );
    await setupUserProfile(
      admins[0]!.userId,
      { action: 'profile.setup', username: 'adm_um', display_name: 'Adm Um', bio: '' },
      repo,
    );

    // Amizade + DM 1-a-1
    await addFriendUseCase(admins[0]!.userId, { action: 'social.add_friend', username: 'troll_x' }, repo);
    await sendDmMessageUseCase(
      admins[0]!.userId,
      'admin',
      {
        action: 'dm.send_message',
        peer_user_id: trollAuth.user.id,
        content: 'Aviso oficial em privado',
        roll_expression: '1d20',
      },
      repo,
    );

    const audited = await auditDmsSuperadminUseCase(saUser, admins[0]!.userId, trollAuth.user.id, repo);
    expect(audited.messages).toHaveLength(1);
    expect(audited.messages[0]!.content).toBe('Aviso oficial em privado');

    // Bloqueio em DM
    await respondFriendUseCase(
      trollAuth.user.id,
      { action: 'social.respond_friend', friend_user_id: admins[0]!.userId, decision: 'block' },
      repo,
    );
    await expect(
      sendDmMessageUseCase(
        admins[0]!.userId,
        'admin',
        { action: 'dm.send_message', peer_user_id: trollAuth.user.id, content: 'Oi' },
        repo,
      ),
    ).rejects.toThrowError(/bloqueou mensagens diretas/i);

    // Denuncia e Votacao Colegiada de 3 Admins para hardware_ban
    const rep = await submitUniversalReportUseCase(
      admins[0]!,
      {
        action: 'report.submit',
        origin_type: 'dm',
        origin_id: audited.channel_id,
        target_user_id: trollAuth.user.id,
        reason_category: 'Ofensa Grave',
        description: 'Discurso de odio persistente em DM.',
        context_session: 'sess_1',
      },
      repo,
    );

    const vote1 = await moderateReportUseCase(
      admins[0]!,
      { action: 'admin.moderate', report_id: rep.report_id, decision: 'hardware_ban' },
      repo,
    );
    expect(vote1.status).toBe('pending');
    expect(vote1.votes_count).toBe(1);

    const vote2 = await moderateReportUseCase(
      admins[1]!,
      { action: 'admin.moderate', report_id: rep.report_id, decision: 'hardware_ban' },
      repo,
    );
    expect(vote2.status).toBe('pending');
    expect(vote2.votes_count).toBe(2);

    const vote3 = await moderateReportUseCase(
      admins[2]!,
      { action: 'admin.moderate', report_id: rep.report_id, decision: 'hardware_ban' },
      repo,
    );
    expect(vote3.status).toBe('resolved');
    expect(vote3.votes_count).toBe(3);

    const devAfterBan = await repo.findDeviceSecurity('fp_troll_dev');
    expect(devAfterBan?.is_hardware_banned).toBe(1);

    await unbanDeviceAdminUseCase(saUser, 'fp_troll_dev', repo);
    const devAfterUnban = await repo.findDeviceSecurity('fp_troll_dev');
    expect(devAfterUnban?.is_hardware_banned).toBe(0);
  });

  it('aplica sigilo de campanhas privadas/segredo_gm, Quick Join pendente, anti-IDOR, privacidade DM e voto unico no forum', async () => {
    const repo = new InMemoryArcanaRepository();
    const gmAuth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sub_sec_gm',
        email: 'secgm@arcana.gg',
        display_name: 'GM Sigilo',
        birth_date: '1990-01-01',
        device_fingerprint: 'fp_sec_gm',
        trust_device: true,
      },
      repo,
    );
    const gmUser = {
      userId: gmAuth.user.id,
      email: gmAuth.user.email,
      role: 'superadmin' as const,
      jti: 'jti_sec_gm',
      deviceFingerprint: 'fp_sec_gm',
      onboardingCompleted: 1,
    };

    const p1Auth = await authenticateGoogleOAuth(
      {
        action: 'oauth_google',
        google_sub: 'sub_sec_p1',
        email: 'secp1@arcana.gg',
        display_name: 'Heroi Um',
        birth_date: '1997-04-04',
        device_fingerprint: 'fp_sec_p1',
        trust_device: true,
      },
      repo,
    );
    const p1User = {
      userId: p1Auth.user.id,
      email: p1Auth.user.email,
      role: 'jogador' as const,
      jti: 'jti_sec_p1',
      deviceFingerprint: 'fp_sec_p1',
      onboardingCompleted: 1,
    };

    await setupUserProfile(
      gmAuth.user.id,
      { action: 'profile.setup', username: 'sec_gm', display_name: 'GM Sigilo', bio: '' },
      repo,
    );
    await setupUserProfile(
      p1Auth.user.id,
      {
        action: 'profile.setup',
        username: 'sec_player1',
        display_name: 'Player 1',
        bio: '',
        dm_privacy: 'friends',
      },
      repo,
    );

    // 1) Campanha privada não vaza em listagem de estranhos
    await createCampaignUseCase(
      gmUser,
      {
        action: 'campaigns.create',
        title: 'Mesa Secreta Privada',
        synopsis: 'Campanha invisivel para nao membros.',
        system_id: 'sys_universal',
        mode: 'ao_vivo',
        schedule_text: 'Domingo',
        max_slots: 4,
        visibility: 'privada',
        icon_name: 'lock',
        banner_preset: 'cidadela_obsidiana',
        age_rating: '16+',
        tags: [],
      },
      repo,
    );

    const pubCmp = await createCampaignUseCase(
      gmUser,
      {
        action: 'campaigns.create',
        title: 'Mesa Publica A',
        synopsis: 'Campanha aberta para testar segredos.',
        system_id: 'sys_universal',
        mode: 'ao_vivo',
        schedule_text: 'Sabado',
        max_slots: 5,
        visibility: 'publica',
        icon_name: 'sword',
        banner_preset: 'cidadela_obsidiana',
        age_rating: '16+',
        tags: [],
      },
      repo,
    );

    await updateCampaignSettingsUseCase(
      gmUser,
      {
        action: 'campaigns.update_settings',
        campaign_id: pubCmp.campaign.id,
        state_patch: {
          discord_webhook_url: 'https://discord.com/api/webhooks/secret',
          flags: { plot_twist: true },
          diary_entries: [
            {
              id: 'd1',
              scope: 'segredo_gm',
              title: 'Vilao Real',
              content: 'O rei e o lich',
              visible_to_players: false,
              author_id: gmUser.userId,
              created_at: new Date().toISOString(),
            },
            {
              id: 'd2',
              scope: 'cronica',
              title: 'Dia 1',
              content: 'Chegada a vila',
              visible_to_players: true,
              author_id: gmUser.userId,
              created_at: new Date().toISOString(),
            },
          ],
        },
      },
      repo,
    );

    const strList = await listCampaignsUseCase(
      p1User.userId,
      { action: 'campaigns.list', filter: 'todas' },
      repo,
    );
    expect(strList.campaigns).toHaveLength(1);
    const sanitizedState = JSON.parse(strList.campaigns[0]!.state_json) as {
      discord_webhook_url?: string;
      flags?: unknown;
      diary_entries: Array<{ scope: string }>;
    };
    expect(sanitizedState.discord_webhook_url).toBeUndefined();
    expect(sanitizedState.flags).toBeUndefined();
    expect(sanitizedState.diary_entries.every((e) => e.scope !== 'segredo_gm')).toBe(true);

    // 2) Quick Join cria candidatura pendente sem ocupar vaga automaticamente
    const qjRes = await quickJoinCampaignUseCase(p1User.userId, pubCmp.campaign.quick_join_code, repo);
    expect(qjRes.application_status).toBe('pending');
    const afterQjCmp = await repo.findCampaignById(pubCmp.campaign.id);
    expect(afterQjCmp?.occupied_slots).toBe(1);

    // 3) Cross-campaign scenes & chat IDOR bloqueados
    const cmpB = await createCampaignUseCase(
      gmUser,
      {
        action: 'campaigns.create',
        title: 'Mesa B',
        synopsis: 'Segunda campanha para testar isolamento.',
        system_id: 'sys_universal',
        mode: 'ao_vivo',
        schedule_text: 'Sexta',
        max_slots: 4,
        visibility: 'publica',
        icon_name: 'shield',
        banner_preset: 'cidadela_obsidiana',
        age_rating: '16+',
        tags: [],
      },
      repo,
    );
    const scnA = await upsertCampaignSceneUseCase(
      gmUser,
      {
        action: 'scenes.upsert',
        campaign_id: pubCmp.campaign.id,
        name: 'Sala A',
        description: '',
        model_type: 'grid_2d',
        is_active: true,
        max_players: 4,
        model_data: {},
        rules_data: [],
        state_data: {},
      },
      repo,
    );
    await expect(
      deleteCampaignSceneUseCase(gmUser, cmpB.campaign.id, scnA.scene.id, repo),
    ).rejects.toThrowError(/nao pertence a esta campanha/i);

    const msgRes = await sendChatMessageUseCase(
      gmUser,
      {
        action: 'chat.send_message',
        channel_id: `cmp:${pubCmp.campaign.id}:geral`,
        campaign_id: pubCmp.campaign.id,
        content: 'Mensagem segura na mesa A',
        with_3d6_roll: false,
        persona: 'ic',
      },
      repo,
    );
    await expect(
      deleteChatMessageUseCase(
        { ...p1User, role: 'mestre' },
        msgRes.message.id,
        cmpB.campaign.id,
        repo,
      ),
    ).rejects.toThrow();
    await expect(
      clearChatChannelUseCase(
        { ...gmUser, role: 'mestre' },
        'taverna-dos-mestres',
        cmpB.campaign.id,
        repo,
      ),
    ).rejects.toThrowError(/nao pertence a campanha/i);

    // 4) Amizade bidirecional pendente + bloqueio DM friends-only
    await expect(
      sendDmMessageUseCase(
        gmUser.userId,
        'superadmin',
        { action: 'dm.send_message', peer_user_id: p1User.userId, content: 'Oi' },
        repo,
      ),
    ).rejects.toThrowError(/apenas de aliados confirmados/i);

    const sentReq = await addFriendUseCase(
      gmUser.userId,
      { action: 'social.add_friend', username: 'sec_player1' },
      repo,
    );
    expect(sentReq.friendship.status).toBe('pending');
    await expect(
      respondFriendUseCase(
        gmUser.userId,
        { action: 'social.respond_friend', friend_user_id: p1User.userId, decision: 'accept' },
        repo,
      ),
    ).rejects.toThrowError(/destinatario/i);

    await respondFriendUseCase(
      p1User.userId,
      { action: 'social.respond_friend', friend_user_id: gmUser.userId, decision: 'accept' },
      repo,
    );
    const dmOk = await sendDmMessageUseCase(
      gmUser.userId,
      'superadmin',
      { action: 'dm.send_message', peer_user_id: p1User.userId, content: 'Agora somos aliados!' },
      repo,
    );
    expect(dmOk.ok).toBe(true);

    // 5) Voto unico por usuario no forum
    const top = await createForumTopicUseCase(
      gmUser,
      {
        action: 'forum.create_topic',
        category: 'Regras',
        title: 'Equilibrio de 3d6',
        content: 'Discussao sobre curvas de probabilidade 3d6.',
      },
      repo,
    );
    const v1 = await upvoteForumTopicUseCase(p1User.userId, top.topic.id, repo);
    expect(v1.voted).toBe(true);
    expect(v1.topic.upvotes).toBe(2);
    const v2 = await upvoteForumTopicUseCase(p1User.userId, top.topic.id, repo);
    expect(v2.voted).toBe(false);
    expect(v2.topic.upvotes).toBe(1);
  });
});
