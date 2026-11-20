# SENAI Lanches Caio Campos

Sistema acadêmico de pedidos para retirada no balcão. O cliente consulta produtos reais, envia o pedido e acompanha o preparo; a equipe autenticada recebe atualizações em tempo real no painel.

## Estrutura

- `mobile/` — app Expo/React Native com TypeScript e Expo Router.
- `web/` — painel React + Vite + TypeScript.
- `supabase/migrations/` — tabelas, índices, RLS e RPCs do banco.
- `supabase/seed.sql` — categorias e seis produtos iniciais.

## Configuração do Supabase

1. Crie um projeto no [Supabase](https://supabase.com/).
2. No **SQL Editor**, execute `supabase/migrations/202611190001_initial_schema.sql` e depois `supabase/seed.sql`.
3. Crie a conta do atendente em **Authentication → Users → Add user**.
4. Vincule essa conta como atendente no SQL Editor, substituindo e-mail e nome:

   ```sql
   insert into public.staff_profiles (id, display_name)
   select id, 'Atendente'
   from auth.users
   where email = 'atendente@exemplo.com'
   on conflict (id) do update
   set display_name = excluded.display_name, is_active = true;
   ```

5. Copie a **Project URL** e a chave pública **anon** (ou **publishable**) em **Project Settings → API**. Use as mesmas credenciais públicas no mobile e no web; nunca use a chave `service_role`.
6. Copie os arquivos `.env.example` para `.env` em cada app e preencha as credenciais:

   ```powershell
   Copy-Item mobile\.env.example mobile\.env
   Copy-Item web\.env.example web\.env
   ```

   `mobile\.env` usa `EXPO_PUBLIC_SUPABASE_URL` e `EXPO_PUBLIC_SUPABASE_ANON_KEY`. `web\.env` usa `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`.

O perfil de atendente é obrigatório para ler e atualizar pedidos. O seed não cria pedidos artificiais nem contas. O banco calcula o total usando os preços cadastrados; o token aleatório do app permite ao cliente acompanhar apenas o próprio pedido.

## Executar

Node.js 20.19+ e npm são necessários.

### Painel web

```powershell
cd web
npm install
npm run dev
```

Abra o endereço local mostrado pelo Vite e entre com a conta criada no Supabase Auth.

### Aplicativo mobile

```powershell
cd mobile
npm install
npx expo install expo-crypto
npx expo start
```

Leia o QR code com o Expo Go. O `expo-crypto` fornece o token aleatório usado para proteger o acompanhamento. Após alterar variáveis `.env`, reinicie o Expo.

### Gerar e compartilhar um APK Android

O perfil `preview` em `mobile/eas.json` gera um APK de distribuição interna, hospedado pelo EAS. As variáveis locais de `mobile/.env` não são enviadas ao build; configure `EXPO_PUBLIC_SUPABASE_URL` e `EXPO_PUBLIC_SUPABASE_ANON_KEY` no projeto Expo, em **Project settings → Environment variables**, para o ambiente `preview`.

```powershell
cd mobile
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
```

Ao terminar, compartilhe o link do build/APK fornecido pelo EAS. A instalação direta não exige publicação na Play Store.

### Testar a integração completa

1. Com o banco configurado, inicie o painel e entre com a conta vinculada a `staff_profiles`.
2. Em outro terminal, inicie o app mobile e abra o cardápio.
3. Adicione um produto, altere a quantidade, informe um nome e confirme o pedido.
4. Envie dois pedidos separados. No app, volte ao cardápio e toque em **Acompanhar pedidos**; confirme que ambos aparecem e podem ser abertos individualmente.
5. Confirme que os pedidos reais aparecem no painel sem recarregar. Avance os status; o mobile deve atualizar em até 7 segundos. Os pedidos entregues permanecem no histórico.
6. No painel, pause um produto e confirme que ele deixa de aparecer no cardápio. Reative-o para disponibilizá-lo novamente.
7. Repita com uma chave inválida e confirme que o app exibe erro de conexão; não use `service_role` para contornar políticas.

### Verificações

```powershell
cd web
npm run build
```

Para validar a compilação TypeScript do app Expo:

```powershell
cd mobile
npx tsc --noEmit
```

## Fluxo e permissões

- O cliente lê apenas categorias e produtos disponíveis e envia itens, quantidades, nome e observação à RPC `create_order`.
- `create_order` valida disponibilidade e limites, calcula os preços atuais no PostgreSQL e grava pedido e itens atomicamente. Os dados não são inseridos diretamente pelo cliente.
- `track_order` só retorna o pedido associado ao token aleatório de acompanhamento; o hash do token fica no banco.
- O app mantém vários pedidos no histórico, incluindo os entregues. A lista e os tokens de acompanhamento são salvos no aparelho (metadados no AsyncStorage e tokens no SecureStore); por segurança, não são sincronizados entre aparelhos.
- Se um pedido for criado, mas o aparelho não conseguir salvar o token seguro, o app avisa que o acompanhamento não será retomável após fechar o aplicativo. Ele não reenvia o pedido automaticamente.
- O atendente autentica via Supabase Auth e precisa de perfil ativo em `staff_profiles`. RLS limita leitura de pedidos e alterações de status a esses perfis.
- O painel acompanha inserções e mudanças em `orders` com Supabase Realtime. O mobile consulta o status pelo RPC protegido a cada 7 segundos, sem expor pedidos de outros clientes. A disponibilidade dos produtos também pode ser gerenciada pelo atendente.
