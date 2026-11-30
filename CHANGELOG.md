# Changelog — ArcanaVTT

Todas as mudanças notáveis deste projeto serão documentadas neste arquivo seguindo o padrão Keep a Changelog e Versionamento Semântico (SemVer).

## [0.2.1-hardened] — Auditoria Integral de Segurança, Correções de Regras & Versão 100% Gratuita

### Corrigido & Endurecido
- **Backend Cloudflare Workers + D1 (`Desenvolvimento/arcana_backend`):**
  - **Autenticação, JWT & Sessões:** Obrigação de `JWT_SECRET` forte (>= 32 chars) e D1 vinculado em produção (`503`); validação estrita de `alg === 'HS256'`, `session.user_id === payload.sub` e expiração de sessão; remoção de `email` das claims do JWT; checagem de `email_verified`, `exp` e calendário UTC real no Google OAuth; remoção do fallback `'2000-01-01'` que burlava a trava LGPD `>= 16 anos`; `lockout_trigger` agora exige Bearer JWT autenticado, revoga dispositivos confiáveis e aplica código com TTL de 15 minutos e máximo de 5 tentativas (`v2`).
  - **Sigilo, RBAC & Anti-IDOR:** `campaigns.list` e `campaigns.lookup_code` sanitizam payloads para não-líderes (ocultando `discord_webhook_url`, `flags`, `segredo_gm`, `roteiro` e pinos ocultos) e isolam mesas privadas; arquivamento automático por inatividade (75 dias); `campaigns.quick_join` passa a criar candidatura `'pending'` sem ocupar vaga automaticamente; whitelisting + validação HTTPS em `state_patch` e mapas; proteção anti-IDOR em `scenes.upsert`/`delete`, citações/exclusão/limpeza de chat e `compendium.upsert`; **Rebaixamento Local** aplicado em canais `cmp:*` e eleição P2P; RoleGate no servidor em `compendium.query` removendo itens `is_all_hidden` e blocos ocultos para jogadores; bloqueio de spoofing de persona `narrador`/`npc` por jogadores comuns; aprovação única de Cartões de Ação restaurando PV/Anima; voto único por usuário (`forum_votes` via migration `0004_security_and_limits_hardening.sql`); votação colegiada de 3 Admins exigindo concordância na mesma decisão; CORS e rate limiting endurecidos.
  - **Exclusão de Funções Pagas:** `admin.generate_creation_key` e `guilds.boost` desativados com `403 PAID_FEATURE_DISABLED`; criação de sistemas liberada gratuitamente para Mestres (limite de 15 próprios) e Admins/Superadmins.
  - Verificado com `npm run typecheck` (0 erros) e `npm test` (Vitest: 3 arquivos, `13/13` testes passando).
- **Aplicativo Mobile Android (`Desenvolvimento/arcana_app`):**
  - Adicionada permissão `android.permission.INTERNET` e corrigido `android:label="ArcanaVTT"` em `AndroidManifest.xml`.
  - Corrigida armadilha de estado pós-login para usuários recorrentes (`loginViewState`), corrigido `logout` (`scope: 'current'`), adicionado `includeAuth: true` em `lockout_trigger`, sanitizadas mensagens de erro (sem expor `baseUrl` ou exceções), corrigidos mapeamentos de `@username` sem duplo `@@`, `ban_reason` real, carga de histórico de canal (`fetchChannelMessages`) e remoção de fallbacks locais falsos em falhas online.
  - Aplicada exclusão das UIs pagas (`KEY-ARC-*` paywall na Forja/Admin e `Guild Boost`), adicionadas preferências faltantes (`showcasePrivacy`, `allowPrivateCampaignDiscovery`, `keepScreenAwake`, `muteDiceAudio`, escala `0.8x–1.5x` sincronizada), expandida a ficha corporal para 12 slots anatômicos, corrigido overflow do Cofre de 50 slots com `Wrap` + Pista 3 segura e embaralhado o tabuleiro de Mahjong com gatilho de vitória.
  - Verificado por auditoria estática Python completa (36 arquivos Dart, 55 wire actions alinhadas ao backend, 100% dos assets SVG e zero referências a funções pagas).

## [0.2.0-universal] — Correção Integral Fase 1 + Fase 2 + Motor Universal Agnóstico

### Alterado & Adicionado
- **Backend Cloudflare Workers + D1 (`Desenvolvimento/arcana_backend`):**
  - Removido completamente o sistema predefinido `AlphaD6 Core v2.4` (`sys_alphad6_v24`) via migration segura `0003_universal_engine_and_phase2.sql` aplicada no banco D1 remoto (`arcana_vtt_db`) e implantado no Worker `arcana-vtt-backend`.
  - Adicionado **Motor Universal Agnóstico de RPG (`universal_rpg_engine.ts`)**: rolagens criptográficas WebCrypto (`XdY+Z`, vantagem/desvantagem `2d20kh1/kl1`, pools `XdY>=T` com dificuldade e desempate, percentuais `1d100<=Alvo`), `parseDiceRange` `{min, max}`, `mergeCompendiumDelta` e comandos universais (`/roll`, `/gmroll`, `/opposed`, `/w`, `/me`, `/ooc`, `/gm`, `/npc`, `/rest`, `/heal`, `/init`, cards de aprovação).
  - Reforçada barreira `PROFILE_INCOMPLETE` (`403` até `profile.setup`), Auto-Login Progressivo (`15 dias` <90d, `30 dias` >=90d), **Sigilo de E-mail LGPD** no Perfil Social (`social.get_profile`), DMs 1-a-1 isoladas (`dm.*`) com auditoria exclusiva do Superadmin, Keys de Criação de Sistema (`KEY-ARC-*`), Banimento em Nível de Mestre (`gm_banned_players`), limite rígido de 1 ficha por jogador por mesa e 18 cenas por campanha com execução autoritativa No-Code `[QUANDO]->[SE]->[ENTÃO]`, Guild Boost Nível 1..5 e Votação Colegiada de 3 Admins para punições graves.
  - Verificado com `npm run typecheck` (0 erros) e `npm test` (Vitest: 3 arquivos, 12/12 testes passando).
- **Aplicativo Mobile Android (`Desenvolvimento/arcana_app`):**
  - Catálogo inicial zero sistemas (`ArcanaSeedData.officialSystems()` e `officialCompendium()` vazios), envio dinâmico de `X-Device-Fingerprint` único e persistência completa de preferências/onboarding em `LocalStorageDatasource`.
  - Atualizado `MainHubScreen` (ícones SVG oficiais, Sidebar fixa `>=900dp` e banner Espectador Fantasma), `HomeTabScreen`, `CampaignsTabScreen`, `SystemsTabScreen`, `CommunitiesTabScreen` (com anúncios oficiais, Guild Boost Nv.1-5, World Wiki, Clãs e Fórum com comentários).
  - Novos fluxos e modais completos: `SocialProfileModal` sem e-mail com 3 abas Discord + Drill-Down + 8 contatos, `DirectMessageModal` 1-a-1, `FriendsManagementModal` (Confirmados/Pendentes/Bloqueados), `NotificationsModal` com aceite de convite direto, `TutorialsCentralModal` Sandbox interativo, `GeneralSettingsModal` sem role-switcher falso e com confirmação de Lockout, `AdminGovernanceModal` com 5 submódulos, `HeroSheetHighlightModal` (9 slots corporais, prata, poderes, contatos, lore, 1-por-mesa), `CampaignGeneralModal` (7 sub-abas) e `workshop_and_scenes_modals.dart` (3 Módulos da Oficina + 6 Modelos de Cena interativos + No-Code Builder com `Capturar Alvo`).
  - Validado com `dart analyze` (`No issues found!`) e `flutter test` (11/11 aprovados nas 3 camadas) + geração do APK Release.

## [0.1.1-fase-1] — Remoção Total de Mocks, Google OAuth 2.0 Real & Sincronização Cloudflare D1

### Alterado
- **Backend Cloudflare Workers + D1 (`Desenvolvimento/arcana_backend`):**
  - Removidos todos os registros fictícios dos arquivos `schema.sql`, `migrations/0001_initial_schema.sql` e do repositório padrão em memória, mantendo apenas o usuário institucional do sistema (`system@arcanavtt.app`), o sistema oficial **AlphaD6 Core v2.4** (`sys_alphad6_v24`) e seus 5 itens oficiais de compêndio.
  - Adicionada validação real de `id_token` Google via `tokeninfo` com verificação opcional de `GOOGLE_CLIENT_ID`, promoção automática do primeiro usuário real cadastrado para `superadmin`, preservação de cargo em `profile.setup`, e novas ações D1 para Guildas (`guilds.create`, `guilds.boost`) e Fichas de Herói (`characters.list`, `characters.upsert`).
  - Validado com `npm run typecheck` (0 erros), `npm test` (11/11 aprovados) e `npx wrangler deploy --dry-run`.
- **Aplicativo Mobile Android (`Desenvolvimento/arcana_app`):**
  - Removidos todos os dados mockados embutidos em `ArcanaSeedData` e `AppController` (campanhas, heróis, guildas, tópicos, chat, amigos, notificações e denúncias agora iniciam vazios e são hidratados diretamente do Cloudflare D1).
  - Integrado pacote `google_sign_in` com seletor real de Conta Google no Android, seletor de data de nascimento (LGPD >= 16 anos), seleção de papel inicial (`Jogador`, `Auxiliar`, `Mestre`) e card configurável para URL do Worker Cloudflare e Google Client ID (`Configurações Gerais` e `LoginScreen`).
  - Implementados estados vazios interativos no Hub Central, Campanhas, Guildas, Fórum, Chat Comunitário, Amigos, Notificações e Governança, além do formulário completo de criação/edição da Ficha de Herói AlphaD6 (`HeroSheetHighlightModal`) e fundação de guildas (`CreateGuildModal`).
  - Atualizada a suíte Flutter em 3 camadas (`dart analyze` com `No issues found!` e `flutter test` com 10/10 aprovados).

## [0.1.0-fase-1] — Fase 1: Login OAuth, Hub Central, Modais Primários & Backend Cloudflare Workers/D1

### Adicionado
- **Backend Serverless Edge (`Desenvolvimento/arcana_backend`):**
  - API em **Hono.js + TypeScript Strict + Zod (Fail-Fast)** preparada para **Cloudflare Workers + D1 SQLite**.
  - Schema relacional completo (`schema.sql` e `migrations/0001_initial_schema.sql`) com 16 tabelas e seed idempotente do sistema oficial **AlphaD6 Core v2.4**.
  - Autenticação 100% Google OAuth 2.0 (`/api/auth`) com verificação etária LGPD (`>= 16 anos`), registro de Dispositivo Confiável (15–30 dias), Hardware Ban (`device_security`), JWT WebCrypto HMAC-SHA256 e Lockout Total com código de recuperação via Resend/Brevo.
  - Gateway `/api/sync` Zero-Trust RBAC (`jogador`, `assistente_mestre`, `mestre`, `admin`, `superadmin`) com SQL 100% parametrizado, Compêndio com ocultação de categorias vazias, Denúncia Universal com autotags automáticas e Sinalização P2P com Eleição Dinâmica de Líder.
  - Suíte automatizada Vitest em 3 camadas (Unitário, Integração e E2E HTTP — 10/10 aprovados) + verificação `wrangler deploy --dry-run`.
- **Aplicativo Mobile Android (`Desenvolvimento/arcana_app`):**
  - Arquitetura Limpa em 4 camadas (`Presentation -> Controllers -> Domain -> Data`) + núcleo visual Dark Fantasy Heráldico (**SVG-First / Zero Emojis**).
  - Motor dinâmico dos **3 Temas Oficiais** (*Modo Escuro Heráldico*, *OLED `#000000`*, *Alto Contraste Solar*) e multiplicador tipográfico (`80%–150%`).
  - **LoginScreen** 100% Google OAuth 2.0 (sem campos de senha) com inspeção interativa dos estados Padrão, Erro/Bloqueio e Sucesso + Onboarding.
  - **MainHubScreen** responsivo (`BottomNavigationBar` <600dp / `NavigationRail` >=600dp), Drawer com Widget Tree Pruning RBAC e as 4 abas principais (*Início*, *Campanhas*, *Sistemas*, *Comunidades*).
  - Modais primários interativos funcionais: Chat Comunitário Híbrido (**WhatsApp + Discord** com bolhas, duplo check e rolagem `3d6` embutida), Quick Join 6 dígitos/QR, Ficha em Destaque AlphaD6 `3d6`, Wizard de Campanha 4 etapas, Painel de Guilda & Guild Boost, Fórum com upvotes, Tutoriais Sandbox, Configurações Gerais com Mixer de Áudio de 4 canais, Painel Admin, Logout Seguro e Denúncia Universal.
  - Suíte Flutter em 3 camadas (`dart analyze` com 0 issues e `flutter test` 9/9 aprovados) e geração do APK Release (`app-release.apk`).

