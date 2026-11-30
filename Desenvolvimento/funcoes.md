# ArcanaVTT — Especificação Técnica de Funções & Contratos (Versão Universal Hardened)

## 1. Endpoints do Backend Cloudflare Worker (`arcana_backend`)

### 1.1. `GET /api/health`
- **Responsabilidade:** Healthcheck público minimalista do Worker sem exposição de topologia interna.
- **Saída (`200 OK`):** `{ ok: true, service: "arcana-vtt-backend", version: "0.2.0-universal", timestamp_utc: string }`.

### 1.2. `POST /api/auth`
- **Proteção:** Rate limiting dedicado por IP (`20 req/min`) além do limite global (`/api/*` `120 req/min`), headers de segurança HSTS/CORS restritivo.
- **Validação (Zod):** Discriminated union por `action`:
  - `oauth_google`: `{ action, id_token?, google_sub, email, display_name, birth_date?, device_fingerprint, trust_device }`
    - **Regras:** Em produção exige `id_token` Google validado no `tokeninfo` (`email_verified === true`, `exp`, `aud` vs `GOOGLE_CLIENT_ID`). Calcula idade UTC estrita (`>= 16 anos` LGPD); sem `birth_date` na criação força preenchimento no `profile.setup`. Verifica `device_security.is_hardware_banned`, `account_status` e `suspended_until`. Emite JWT HMAC-SHA256 sem e-mail em claims (`sub`, `role`, `jti`, `dfp`), com TTL progressivo (`15d` para <90d, `30d` para >=90d; `1d` se não confiável).
  - `lockout_trigger`: **Autenticado via Bearer JWT.** Permite ao usuário bloquear sua própria conta (ou Admin/Superadmin moderar alvo), revogando todas as sessões e dispositivos confiáveis e gerando código de 6 dígitos com TTL de 15 minutos e limite de 5 tentativas.
  - `lockout_verify`: `{ action, email, recovery_code, device_fingerprint }` — Valida hash SHA-256, expiração e contagem de tentativas antes de restaurar `account_status = 'active'`.
  - `logout`: `{ action, scope: 'current' | 'global' }` — Revoga a sessão atual ou todas as sessões do usuário.

### 1.3. `POST /api/sync` (Autenticado via Bearer JWT)
- **Middleware Zero-Trust:** Valida algoritmo `HS256` e assinatura do JWT, exige `JWT_SECRET` >= 32 chars e D1 obrigatório em produção (`503`), valida `session.user_id === payload.sub`, `session.expires_at > now`, `revoked = 0`, status ativo, Hardware Ban e barreira `PROFILE_INCOMPLETE`.
- **Ações Suportadas (`action`):**
  1. `profile.setup`: Atualiza `@username`, `display_name`, `bio`, `contacts`, `theme_preference`, `font_scale` (`0.8..1.5`) e privacidade (`dm_privacy`, `showcase_privacy`, `allow_private_campaign_discovery`), exigindo validação LGPD `>= 16 anos`.
  2. `campaigns.*`: Listagem com isolamento de mesas privadas, sanitização estrita para não-líderes (oculta `discord_webhook_url`, `flags`, `segredo_gm`, `roteiro` e pinos ocultos do GM), arquivamento automático por inatividade (75 dias), **Quick Join (`campaigns.quick_join`) como candidatura pendente**, gestão de elenco, banimento por Mestre e edição autoritativa whitelisted de configurações.
  3. `scenes.*`: Oficina com até 18 cenas por campanha, proteção anti-IDOR entre campanhas e motor de gatilhos No-Code (`[QUANDO]->[SE]->[ENTÃO]`) com validação de coordenadas, limites de cura/dano (`0..100`) e transferência intra-campanha.
  4. `systems.*` & `compendium.*`: **Forja gratuita para `mestre`, `admin` e `superadmin`** (até 15 sistemas próprios por Mestre), herança Delta, `parseDiceRange` `{min, max}`, limite de 100 itens por categoria e **RoleGate estrito em `compendium.query`** (oculta itens `is_all_hidden` e blocos `is_visible: false`/`role_gate: mestre` para jogadores).
  5. `communities.*`, `forum.*`, `chat.*`: Isolamento de canais `cmp:*` por campanha e **Rebaixamento Local** para `/gmroll`, sigilo estrito de sussurros (`/w`), bloqueio de persona `narrador`/`npc` para jogadores comuns, aprovação única de Cartões de Ação com restauração real de PV/Anima, proteção anti-IDOR em citações/exclusão/limpeza, voto único por usuário (`forum_votes`) e **Guildas gratuitas Nível 1** (funções pagas `guilds.boost` e `admin.generate_creation_key` desativadas com `403 PAID_FEATURE_DISABLED`).
  6. `social.*` & `dm.*`: Perfil Discord sem vazamento de e-mail, enforcement de `showcase_privacy` e `dm_privacy` (`everyone`/`friends`/`table_only`), fluxo bidirecional seguro de amizades pendentes, bloqueio em DMs e fichas limitadas a 1 por jogador por campanha (`idx_characters_user_campaign`).
  7. `report.submit` & `admin.*`: Denúncia universal sanitizada com autotags, governança Zero-Trust protegendo `superadmin`, votação colegiada de 3 Admins concordando na mesma decisão grave (`warning`, `unpublish`, `suspend_*`, `hardware_ban`) e auditoria exclusiva do Superadmin.
  8. `sync.presence` & `sync.signal`: Eleição Dinâmica de Líder P2P usando `table_role` local da campanha, TTL de 45s e entrega de `pending_signals`.

---

## 2. Casos de Uso & Módulos do App Flutter (`arcana_app`)

1. **`LocalStorageDatasource` & `CloudflareEdgeClient`:** Comunicação HTTPS com `Authorization` opcional no `/api/auth`, timeout de 8s, zero exposição de `baseUrl` ou exceções brutas, limpeza completa de sessão e persistência de tema, `fontScale` (`0.8..1.5`) e privacidade.
2. **`AppController`:** Corrige retorno de usuários já onboarded (`OAuthSecurityState.padrao`), envia `scope: 'current'` no logout, autentica `lockout_trigger` com JWT, remove fallbacks falsos em falhas online, carrega histórico de chat (`fetchChannelMessages`), mapeia `owner_username`/`leader_username`/`ban_reason`, remove fluxos pagos e sincroniza privacidade.
3. **UI & Modais (`presentation/`):** Manifesto Android com permissão `INTERNET` e rótulo `ArcanaVTT`; Forja gratuita de Sistemas sem `KEY-ARC`; Guildas sem cobrança de Boost; Painel Geral com 100% das opções de privacidade/acessibilidade; Cofre (`Wrap` até 50 slots e Pista 3 sem vazar a resposta); Mahjong embaralhado com gatilho de vitória; Ficha corporal com 12 slots anatômicos e clamping de PV/Anima; e suíte Zero Emojis (SVG-First).
