import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { createClient, type Session } from '@supabase/supabase-js';
import './App.css';

type Status = 'pending' | 'preparing' | 'ready' | 'delivered';
type OrderItem = {
  id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
};
type Order = {
  id: string;
  order_number: number;
  customer_name: string;
  observation: string | null;
  status: Status;
  total_amount: number;
  created_at: string;
  order_items: OrderItem[];
};
type Product = {
  id: string;
  name: string;
  description: string;
  price: number;
  available: boolean;
};
type StaffProfile = { display_name: string; is_active: boolean };

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const publicKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const configured = Boolean(
  url && publicKey && !url.includes('your-project') && !publicKey.startsWith('your-'),
);
const supabase = configured ? createClient(url!, publicKey!) : null;
const money = (amount: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(amount);
const statusNames: Record<Status, string> = {
  pending: 'Na fila',
  preparing: 'Em preparo',
  ready: 'Pronto',
  delivered: 'Entregue',
};
const nextStatus: Partial<Record<Status, Status>> = {
  pending: 'preparing',
  preparing: 'ready',
  ready: 'delivered',
};

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : 'Ocorreu um erro. Tente novamente.';
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!configured);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [staffName, setStaffName] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const activeOrders = useMemo(() => orders.filter((order) => order.status !== 'delivered'), [orders]);
  const counts = useMemo(
    () => ({
      pending: activeOrders.filter((order) => order.status === 'pending').length,
      preparing: activeOrders.filter((order) => order.status === 'preparing').length,
      ready: activeOrders.filter((order) => order.status === 'ready').length,
    }),
    [activeOrders],
  );

  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (sessionError) setError(sessionError.message);
      setSession(data.session);
      setAuthReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthReady(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const loadOrders = useCallback(async () => {
    if (!supabase) return;
    const { data, error: requestError } = await supabase
      .from('orders')
      .select(
        'id,order_number,customer_name,observation,status,total_amount,created_at,order_items(id,product_name,quantity,unit_price,line_total)',
      )
      .order('created_at', { ascending: false })
      .limit(100);
    if (requestError) throw requestError;
    setOrders((data ?? []) as Order[]);
    setUpdatedAt(new Date());
  }, []);

  const loadProducts = useCallback(async () => {
    if (!supabase) return;
    const { data, error: requestError } = await supabase
      .from('products')
      .select('id,name,description,price,available')
      .order('name');
    if (requestError) throw requestError;
    setProducts((data ?? []) as Product[]);
  }, []);

  useEffect(() => {
    if (!session || !supabase) return;
    let active = true;
    const initialize = async () => {
      setError('');
      setAccessDenied(false);
      const { data: profile, error: profileError } = await supabase
        .from('staff_profiles')
        .select('display_name,is_active')
        .eq('id', session.user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile || !(profile as StaffProfile).is_active) {
        if (active) setAccessDenied(true);
        return;
      }
      if (active) setStaffName((profile as StaffProfile).display_name);
      await Promise.all([loadOrders(), loadProducts()]);
    };
    void initialize().catch((cause: unknown) => {
      if (active) setError(errorMessage(cause));
    });
    const channel = supabase
      .channel('staff-orders-and-products')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void loadOrders().catch((cause: unknown) => active && setError(errorMessage(cause)));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => {
        void loadProducts().catch((cause: unknown) => active && setError(errorMessage(cause)));
      })
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' && active) {
          setError('Não foi possível conectar às atualizações em tempo real.');
        } else if (status === 'SUBSCRIBED' && active) {
          void loadOrders().catch((cause: unknown) => setError(errorMessage(cause)));
        }
      });
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [session, loadOrders, loadProducts]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError('');
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (signInError) setError(signInError.message);
  }

  async function signOut() {
    if (!supabase) return;
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(signOutError.message);
    setOrders([]);
    setProducts([]);
  }

  async function updateOrder(order: Order) {
    if (!supabase || !nextStatus[order.status]) return;
    setBusy(true);
    setError('');
    const { error: updateError } = await supabase
      .from('orders')
      .update({ status: nextStatus[order.status] })
      .eq('id', order.id);
    setBusy(false);
    if (updateError) setError(updateError.message);
    else {
      try {
        await loadOrders();
      } catch (cause) {
        setError(errorMessage(cause));
      }
    }
  }

  async function toggleAvailability(product: Product) {
    if (!supabase) return;
    setBusy(true);
    setError('');
    const { error: updateError } = await supabase
      .from('products')
      .update({ available: !product.available })
      .eq('id', product.id);
    setBusy(false);
    if (updateError) setError(updateError.message);
    else {
      try {
        await loadProducts();
      } catch (cause) {
        setError(errorMessage(cause));
      }
    }
  }

  if (!configured) {
    return (
      <main className="setup-page">
        <Brand />
        <section className="login-card">
          <div className="status-icon">!</div>
          <h1>Configure o Supabase</h1>
          <p>Crie <code>web/.env</code> com a URL do projeto e a chave pública anon/publishable.</p>
          <p className="muted">
            Consulte o README para aplicar o banco, criar o usuário atendente e iniciar o painel.
          </p>
        </section>
      </main>
    );
  }

  if (!authReady) {
    return (
      <main className="setup-page">
        <Brand />
        <p className="muted">Conectando…</p>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="setup-page">
        <Brand />
        <form className="login-card" onSubmit={(event) => void signIn(event)}>
          <span className="eyebrow">PAINEL DO ATENDENTE</span>
          <h1>Entrar no balcão</h1>
          <p className="muted">Acesse com sua conta autorizada pela cantina.</p>
          <label htmlFor="email">E-mail</label>
          <input
            id="email"
            autoComplete="username"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <label htmlFor="password">Senha</label>
          <input
            id="password"
            autoComplete="current-password"
            type="password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {error && <p className="error">{error}</p>}
          <button className="primary-button full-width" type="submit" disabled={busy}>
            {busy ? 'Entrando…' : 'Entrar'}
          </button>
        </form>
      </main>
    );
  }

  if (accessDenied) {
    return (
      <main className="setup-page">
        <Brand />
        <section className="login-card">
          <div className="status-icon">!</div>
          <h1>Acesso não autorizado</h1>
          <p className="muted">
            Esta conta não possui perfil ativo de atendente. Peça ao administrador para vinculá-la a
            staff_profiles.
          </p>
          <button className="secondary-button" onClick={() => void signOut()}>
            Sair da conta
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="dashboard">
      <header className="topbar">
        <Brand />
        <div className="user-area">
          <span className="avatar">{(staffName || 'A').slice(0, 1).toUpperCase()}</span>
          <span className="staff-name">{staffName || session.user.email}</span>
          <button className="text-button" onClick={() => void signOut()}>
            Sair
          </button>
        </div>
      </header>

      <section className="greeting">
        <p className="muted">Olá, {staffName || 'atendente'} 👋</p>
        <h1>Balcão de pedidos</h1>
        <p className="muted">Acompanhe os pedidos recebidos e atualize cada etapa.</p>
      </section>

      {error && (
        <div className="error-banner" role="alert">
          {error}
          <button aria-label="Fechar aviso" onClick={() => setError('')}>×</button>
        </div>
      )}

      <section className="summary-grid" aria-label="Resumo dos pedidos ativos">
        <SummaryCard count={counts.pending} label="Na fila" tone="red" />
        <SummaryCard count={counts.preparing} label="Em preparo" tone="yellow" />
        <SummaryCard count={counts.ready} label="Pronto" tone="green" />
      </section>

      <div className="content-grid">
        <section className="orders-section">
          <div className="section-heading">
            <div>
              <h2>Pedidos ativos</h2>
              <p>{activeOrders.length} {activeOrders.length === 1 ? 'pedido' : 'pedidos'}</p>
            </div>
            <button
              className="secondary-button"
              onClick={() => void loadOrders().catch((cause: unknown) => setError(errorMessage(cause)))}
            >
              ↻ Atualizar
            </button>
          </div>
          {activeOrders.length === 0 ? (
            <div className="empty-state">
              <span>🍽️</span>
              <h3>Nenhum pedido ativo</h3>
              <p>Os novos pedidos aparecerão aqui automaticamente.</p>
            </div>
          ) : (
            <div className="order-list">
              {activeOrders.map((order) => (
                <article className="order-card" key={order.id}>
                  <div className="order-card-top">
                    <strong className="order-number">#{String(order.order_number).padStart(3, '0')}</strong>
                    <strong className="customer-name">{order.customer_name}</strong>
                    <span className={`status-pill status-${order.status}`}>{statusNames[order.status]}</span>
                  </div>
                  <div className="order-items">
                    {order.order_items.map((item) => (
                      <span key={item.id}>
                        {item.quantity}× {item.product_name}
                      </span>
                    ))}
                  </div>
                  {order.observation && <p className="observation">Obs.: {order.observation}</p>}
                  <div className="order-card-bottom">
                    <span className="muted">{new Date(order.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
                    <strong>{money(order.total_amount)}</strong>
                  </div>
                  {nextStatus[order.status] && (
                    <button
                      className="primary-button order-action"
                      disabled={busy}
                      onClick={() => void updateOrder(order)}
                    >
                      {order.status === 'pending' && 'Iniciar preparo'}
                      {order.status === 'preparing' && 'Marcar como pronto'}
                      {order.status === 'ready' && 'Marcar como entregue'}
                      <span aria-hidden="true"> →</span>
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          {updatedAt && (
            <p className="last-updated">↻ Atualizado às {updatedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</p>
          )}
        </section>

        <section className="products-section">
          <div className="section-heading">
            <div>
              <h2>Disponibilidade</h2>
              <p>Ative ou pause itens do cardápio</p>
            </div>
          </div>
          <div className="product-list">
            {products.map((product) => (
              <div className="availability-row" key={product.id}>
                <div>
                  <strong>{product.name}</strong>
                  <span>{money(product.price)}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={product.available}
                  aria-label={`${product.available ? 'Pausar' : 'Ativar'} ${product.name}`}
                  disabled={busy}
                  className={`toggle ${product.available ? 'toggle-on' : ''}`}
                  onClick={() => void toggleAvailability(product)}
                >
                  <span />
                </button>
              </div>
            ))}
            {products.length === 0 && <p className="muted">Carregando produtos…</p>}
          </div>
        </section>
      </div>
    </main>
  );
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">SENAI</span>
      <span>Lanches</span>
    </div>
  );
}

function SummaryCard({ count, label, tone }: { count: number; label: string; tone: string }) {
  return (
    <div className={`summary-card summary-${tone}`}>
      <strong>{String(count).padStart(2, '0')}</strong>
      <span>{label}</span>
    </div>
  );
}
