# Lista de Tarefas — ArcanaVTT

## Fase 1 — Infraestrutura, Autenticação Google OAuth & Hub Central
- [x] API Cloudflare Workers (Hono + TypeScript + Zod + D1) com fail-closed em produção, JWT `HS256` estrito e rate limiting por escopo/IP
- [x] Login 100% Google OAuth 2.0 (validação `email_verified`/`exp`, barreira LGPD >= 16 anos rigorosa, Hardware Ban, Lockout Total autenticado com TTL 15min e máx. 5 tentativas)
- [x] Papel inicial obrigatório `jogador` no onboarding + promoção automática do primeiro usuário real para `superadmin`
- [x] Hub Central responsivo (`BottomNavigationBar` / `NavigationRail` / Sidebar fixa `>=900dp`) com ícones SVG oficiais (Zero Emojis) e retorno direto ao hub para usuários já cadastrados
- [x] 3 Temas Dinâmicos (*Escuro Heráldico*, *OLED*, *Alto Contraste Solar*) + escala de fonte `80%–150%` e controles completos de privacidade/tela persistentes
- [x] Modais Sociais (Notificações com Convite Direto, Perfil Discord sem expor e-mail e respeitando `showcase_privacy`, Amigos com fluxo pendente bidirecional, DMs 1-a-1 com `dm_privacy`, Tutoriais Sandbox, Configurações Gerais e Governança Admin colegiada)

## Fase 2 — Campanhas, Oficina do Mestre & Versão Gratuita Sem Funções Pagas
- [x] Remoção total de sistemas pré-populados (`Zero Hardcoded RPG Systems`) e **exclusão das funções pagas** (`KEY-ARC-*` paywall e `Guild Boost`), mantendo criação gratuita de sistemas para Mestres (até 15) e Guildas gratuitas Nível 1
- [x] Motor Universal Agnóstico + **Rebaixamento Local** estrito para `/gmroll`, `/gm`, `/npc` e eleição P2P
- [x] Compêndio Delta com Herança (`mergeCompendiumDelta`), `parseDiceRange` `{min, max}`, **RoleGate efetivo no servidor** e limite de 100 itens por categoria
- [x] Wizard de Campanha + Sanitização Zero-Leak (oculta webhook, flags e `segredo_gm` de jogadores) + Arquivamento automático 75d + Quick Join como candidatura pendente + Ficha de Herói (12 slots anatômicos, máx. 1 por mesa no D1)
- [x] Oficina do Mestre anti-IDOR (18 cenas, No-Code Builder com verificação de coordenadas/limites, 25 mapas globais + `sanitizeUrl`) e 6 Modelos de Cena jogáveis (Cofre `Wrap` 50 slots com Pista 3 segura, Mahjong embaralhado com vitória)
- [x] Suítes automatizadas Backend (`npm run typecheck` 0 erros, Vitest `13/13` aprovados), migração SQL `0004` e auditoria estática completa do app Flutter (36 arquivos Dart, 55 actions, zero vazamentos pagos)
