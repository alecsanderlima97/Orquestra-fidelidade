# Orquestra Fidelidade

SaaS independente para programas de fidelidade por selos. A aplicação usa Vercel para hospedagem, Supabase Auth/PostgreSQL para autenticação e dados, e mantém cartão web, QR Code, selos, recompensas, histórico, formas de pagamento e integração opcional com Google Wallet.

## Desenvolvimento local

Requer Node.js 24 ou superior.

```bash
npm install
Copy-Item .env.example .env
npm start
```

Acesse <http://localhost:3000>. O arquivo `.env` precisa apontar para um projeto Supabase com a migração aplicada.

## Banco e isolamento

A migração em `supabase/migrations/20261215180000_cloud_schema.sql` cria:

- `businesses`, `customers`, `events` e `wallet_sync`;
- vínculo de cada estabelecimento com um usuário do Supabase Auth;
- RLS para que um usuário autenticado só consulte e atualize o próprio estabelecimento;
- funções públicas restritas para adesão via QR e leitura de cartão por segredo;
- função transacional idempotente para registrar selo/resgate sem corrida entre requisições.

Aplicar a migração no projeto Supabase antes do primeiro uso. Depois, configure o Auth para o endereço da aplicação e decida se a confirmação de e-mail será obrigatória. O cadastro mostra uma mensagem orientando a confirmação quando o projeto exigir isso.

## Configuração da Vercel

Crie um projeto Vercel ligado ao repositório GitHub e adicione as variáveis abaixo em Development, Preview e Production:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `PUBLIC_URL` com a URL pública HTTPS
- `NODE_ENV=production`

Não publique `.env`, chaves privadas, JSON de conta de serviço ou tokens. O `.gitignore` já bloqueia esses arquivos.

## Google Wallet

A integração é server-side e aceita `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SERVICE_ACCOUNT_BASE64` ou `GOOGLE_SERVICE_ACCOUNT_FILE` para desenvolvimento local. Em Vercel, prefira a variável JSON ou Base64 como segredo criptografado.

Também são necessários `GOOGLE_ISSUER_ID` e `GOOGLE_LOGO_URL` HTTPS. A conta de serviço precisa estar autorizada no emissor Google Wallet e a API precisa estar ativa. Sem credenciais oficiais, o cartão web continua funcionando e o botão da carteira permanece oculto.

## Testes

```bash
npm test
```

O teste local verifica o contrato da função Vercel e a proteção de rota sem sessão. O fluxo completo deve ser validado no navegador após o Supabase e a Vercel estarem configurados: cadastro, login, QR, adesão, cartão, selo, resgate, isolamento e impressão em PDF.

## Licença

O gerador QR em `vendor/QRCode` mantém os avisos de licença MIT dos arquivos originais. O restante da aplicação foi criado para este projeto.
