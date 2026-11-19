import { StatusBar } from 'expo-status-bar';
import * as Crypto from 'expo-crypto';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { loadSavedOrderRefs, loadSavedOrderTokens, saveTrackedOrder } from './order-storage';
import { isSupabaseConfigured, supabase } from './supabase';
import type { Category, OrderStatus, Product, SavedOrderRef, TrackedOrder } from './types';

type Screen = 'welcome' | 'menu' | 'orders' | 'checkout' | 'tracking';
type CreateOrderResult = { id: string; order_number: number };

const red = '#c92f27';
const ink = '#2c2521';
const muted = '#81776f';
const money = (amount: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(amount);
const statusNames: Record<OrderStatus, string> = {
  pending: 'Não começou',
  preparing: 'Sendo preparado',
  ready: 'Pronto para entrega',
  delivered: 'Entregue',
};
const productEmoji: Record<string, string> = {
  'hamburguer-artesanal': '🍔',
  'x-bacon': '🥓',
  'x-salada': '🥬',
  'batata-frita': '🍟',
  refrigerante: '🥤',
  'suco-natural': '🧃',
};

export default function OrderApp() {
  const router = useRouter();
  const { step, orderId } = useLocalSearchParams<{ step?: string; orderId?: string }>();
  const screen: Screen = resolveScreen(step);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [customerName, setCustomerName] = useState('');
  const [observation, setObservation] = useState('');
  const [orderRefs, setOrderRefs] = useState<SavedOrderRef[]>([]);
  const [orderTokens, setOrderTokens] = useState<Record<string, string>>({});
  const [trackedOrders, setTrackedOrders] = useState<Record<string, TrackedOrder>>({});
  const [trackingErrors, setTrackingErrors] = useState<Record<string, string>>({});
  const trackedOrdersRef = useRef(trackedOrders);
  const [loadingSavedOrders, setLoadingSavedOrders] = useState(true);
  const [storageWarning, setStorageWarning] = useState('');
  const [loadingMenu, setLoadingMenu] = useState(isSupabaseConfigured);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const navigateTo = (next: Screen, selectedOrderId?: string) => {
    router.setParams({
      step: next === 'welcome' ? undefined : next,
      orderId: next === 'tracking' ? selectedOrderId : undefined,
    });
  };

  const cartItems = useMemo(
    () => products.filter((product) => (cart[product.id] ?? 0) > 0),
    [cart, products],
  );
  const itemCount = cartItems.reduce((sum, product) => sum + cart[product.id], 0);
  const total = cartItems.reduce((sum, product) => sum + product.price * cart[product.id], 0);
  const visibleProducts =
    selectedCategory === 'all'
      ? products
      : products.filter((product) => product.category_id === selectedCategory);
  const activeOrderRefs = orderRefs.filter(
    (order) => trackedOrders[order.id]?.status !== 'delivered',
  );
  const deliveredOrderRefs = orderRefs.filter(
    (order) => trackedOrders[order.id]?.status === 'delivered',
  );
  const selectedOrder = orderId ? trackedOrders[orderId] : undefined;
  const selectedOrderRef = orderRefs.find((order) => order.id === orderId);
  const selectedOrderError = orderId ? trackingErrors[orderId] : undefined;

  useEffect(() => {
    if (!supabase) return;
    Promise.all([
      supabase.from('categories').select('id,name,slug').order('name'),
      supabase
        .from('products')
        .select('id,category_id,name,description,price,available,slug')
        .eq('available', true)
        .order('name'),
    ])
      .then(([categoryResult, productResult]) => {
        if (categoryResult.error) throw categoryResult.error;
        if (productResult.error) throw productResult.error;
        setCategories((categoryResult.data ?? []) as Category[]);
        setProducts((productResult.data ?? []) as Product[]);
      })
      .catch((cause: unknown) => setError(messageOf(cause, 'Não foi possível carregar o cardápio.')))
      .finally(() => setLoadingMenu(false));
  }, []);

  useEffect(() => {
    let active = true;
    const restoreSavedOrders = async () => {
      try {
        const refs = await loadSavedOrderRefs();
        const { tokens, missingIds } = await loadSavedOrderTokens(refs);
        if (!active) return;
        setOrderRefs(refs);
        setOrderTokens(tokens);
        setStorageWarning('');
        if (missingIds.length > 0) {
          setTrackingErrors(
            Object.fromEntries(
              missingIds.map((id) => [id, 'Token seguro indisponível neste aparelho.']),
            ),
          );
          setStorageWarning(
            'Não foi possível recuperar o acompanhamento de um ou mais pedidos salvos.',
          );
        }
      } catch (cause) {
        if (active) {
          setStorageWarning(
            `Não foi possível carregar os pedidos salvos: ${messageOf(cause, 'erro desconhecido')}`,
          );
        }
      } finally {
        if (active) setLoadingSavedOrders(false);
      }
    };
    void restoreSavedOrders();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    trackedOrdersRef.current = trackedOrders;
  }, [trackedOrders]);

  useEffect(() => {
    if (!supabase || Object.keys(orderTokens).length === 0) return;
    const client = supabase;
    let active = true;
    const refreshActiveOrders = async () => {
      const entries = Object.entries(orderTokens).filter(
        ([id]) => trackedOrdersRef.current[id]?.status !== 'delivered',
      );
      const results = await Promise.all(
        entries.map(async ([id, token]) => {
          try {
            const { data, error: requestError } = await client.rpc('track_order', {
              p_tracking_token: token,
            });
            if (requestError) return { id, order: null, error: requestError.message };
            if (!data) return { id, order: null, error: 'Pedido não encontrado.' };
            return { id, order: data as unknown as TrackedOrder, error: '' };
          } catch (cause) {
            return {
              id,
              order: null,
              error: messageOf(cause, 'Não foi possível atualizar o pedido.'),
            };
          }
        }),
      );
      if (!active) return;

      const updates: Record<string, TrackedOrder> = {};
      for (const result of results) {
        if (result.order) updates[result.id] = result.order;
      }
      setTrackingErrors((current) => {
        const next = { ...current };
        for (const result of results) {
          if (result.order) delete next[result.id];
          else next[result.id] = result.error;
        }
        return next;
      });
      if (Object.keys(updates).length > 0) {
        setTrackedOrders((current) => ({ ...current, ...updates }));
      }
    };
    void refreshActiveOrders();
    const timer = setInterval(() => void refreshActiveOrders(), 7000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [orderTokens]);

  function changeQuantity(productId: string, delta: number) {
    setCart((current) => {
      const next = { ...current };
      const quantity = (next[productId] ?? 0) + delta;
      if (quantity <= 0) delete next[productId];
      else next[productId] = Math.min(quantity, 50);
      return next;
    });
  }

  async function submitOrder() {
    if (!supabase || !customerName.trim() || cartItems.length === 0) return;
    setSubmitting(true);
    setError('');
    const token = Crypto.randomUUID();
    let data: unknown;
    let requestError: Error | null = null;
    try {
      const response = await supabase.rpc('create_order', {
        p_customer_name: customerName.trim(),
        p_tracking_token: token,
        p_items: cartItems.map((product) => ({
          product_id: product.id,
          quantity: cart[product.id],
        })),
        p_observation: observation.trim() || null,
      });
      data = response.data;
      requestError = response.error;
    } catch (cause) {
      requestError = new Error(
        `${messageOf(cause, 'Falha de comunicação.')}. Se a confirmação não apareceu, verifique com a cantina antes de enviar novamente.`,
      );
    }
    setSubmitting(false);
    if (requestError) {
      setError(requestError.message);
      return;
    }
    const createdOrder = parseCreateOrderResult(data);
    if (!createdOrder) {
      setError(
        'O servidor não retornou os dados do pedido. Ele pode ter sido criado; verifique antes de tentar novamente.',
      );
      return;
    }
    const orderRef: SavedOrderRef = createdOrder;
    setOrderRefs((current) => [
      orderRef,
      ...current.filter((savedOrder) => savedOrder.id !== orderRef.id),
    ]);
    setOrderTokens((current) => ({ ...current, [orderRef.id]: token }));
    setTrackedOrders((current) => {
      const next = { ...current };
      delete next[orderRef.id];
      return next;
    });
    setTrackingErrors((current) => {
      const next = { ...current };
      delete next[orderRef.id];
      return next;
    });
    setCart({});
    try {
      await saveTrackedOrder(orderRef, token);
    } catch (cause) {
      setStorageWarning(
        `O pedido #${String(orderRef.order_number).padStart(3, '0')} foi criado, mas não ficará salvo neste aparelho: ${messageOf(cause, 'falha ao gravar o acompanhamento')}`,
      );
    }
    navigateTo('tracking', orderRef.id);
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {screen === 'welcome' && (
          <ScrollView contentContainerStyle={styles.welcome}>
            <Brand />
            <View style={styles.hero}>
              <Text style={styles.heroBadge}>♨  FEITO NA HORA</Text>
              <Text style={styles.heroFood}>🍔</Text>
              <Text style={styles.heroCaption}>Seu intervalo merece.</Text>
            </View>
            <Text style={styles.welcomeTitle}>
              Bateu a fome?{'\n'}
              <Text style={styles.accent}>Bora de lanche.</Text>
            </Text>
            <Text style={styles.welcomeDescription}>
              Escolha seus favoritos, faça seu pedido e retire na cantina. Simples assim.
            </Text>
            {!isSupabaseConfigured && <ConfigNotice />}
            {!!error && <ErrorText>{error}</ErrorText>}
            <View style={styles.welcomeFooter}>
              <Text style={styles.hours}>◷  Seg–sex, 7h às 21h  ·  Retirada no balcão</Text>
              <PrimaryButton title="Ver cardápio   →" onPress={() => navigateTo('menu')} />
            </View>
          </ScrollView>
        )}

        {screen === 'menu' && (
          <View style={styles.flex}>
            <ScrollView contentContainerStyle={styles.page}>
              <Brand />
              <Text style={styles.eyebrow}>CARDÁPIO</Text>
              <Text style={styles.title}>O que vai ser hoje?</Text>
              <Text style={styles.subtitle}>Seu intervalo, com mais sabor.</Text>
              {(loadingSavedOrders || orderRefs.length > 0) && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => navigateTo('orders')}
                  style={styles.resumeTracking}
                >
                  <Text style={styles.resumeTrackingText}>
                    {loadingSavedOrders
                      ? 'Carregando pedidos…'
                      : `Acompanhar pedidos (${orderRefs.length})   →`}
                  </Text>
                </Pressable>
              )}
              {!!storageWarning && <StorageNotice>{storageWarning}</StorageNotice>}
              {!isSupabaseConfigured && <ConfigNotice />}
              {!!error && <ErrorText>{error}</ErrorText>}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}>
                <CategoryChip
                  label="Todos"
                  selected={selectedCategory === 'all'}
                  onPress={() => setSelectedCategory('all')}
                />
                {categories.map((category) => (
                  <CategoryChip
                    key={category.id}
                    label={category.name}
                    selected={selectedCategory === category.id}
                    onPress={() => setSelectedCategory(category.id)}
                  />
                ))}
              </ScrollView>
              {loadingMenu ? (
                <ActivityIndicator color={red} style={styles.loader} />
              ) : visibleProducts.length ? (
                visibleProducts.map((product) => (
                  <View key={product.id} style={styles.productCard}>
                    <View style={styles.productArt}>
                      <Text style={styles.productEmoji}>{productEmoji[product.slug] ?? '🍽️'}</Text>
                    </View>
                    <View style={styles.productInfo}>
                      <Text style={styles.productName}>{product.name}</Text>
                      <Text style={styles.productDescription}>{product.description}</Text>
                      <Text style={styles.productPrice}>{money(product.price)}</Text>
                    </View>
                    {cart[product.id] ? (
                      <View style={styles.quantityControl}>
                        <QuantityButton
                          title="−"
                          onPress={() => changeQuantity(product.id, -1)}
                        />
                        <Text style={styles.quantityText}>{cart[product.id]}</Text>
                        <QuantityButton
                          title="+"
                          onPress={() => changeQuantity(product.id, 1)}
                        />
                      </View>
                    ) : (
                      <Pressable
                        accessibilityLabel={`Adicionar ${product.name}`}
                        onPress={() => changeQuantity(product.id, 1)}
                        style={styles.addButton}
                      >
                        <Text style={styles.addButtonText}>+</Text>
                      </Pressable>
                    )}
                  </View>
                ))
              ) : (
                <Text style={styles.emptyText}>Nenhum produto disponível no momento.</Text>
              )}
              <Text style={styles.footnote}>Feito na cantina. Retirado por você.</Text>
            </ScrollView>
            {itemCount > 0 && (
              <View style={styles.stickyBar}>
                <PrimaryButton
                  title={`Ver pedido  ·  ${money(total)}   →`}
                  onPress={() => {
                    setError('');
                    navigateTo('checkout');
                  }}
                />
              </View>
            )}
          </View>
        )}

        {screen === 'orders' && (
          <ScrollView contentContainerStyle={styles.page}>
            <BackButton onPress={() => navigateTo('menu')} />
            <Text style={styles.eyebrow}>ACOMPANHAMENTO</Text>
            <Text style={styles.title}>Seus pedidos</Text>
            <Text style={styles.subtitle}>Acompanhe pedidos atuais e consulte os entregues.</Text>
            {!!storageWarning && <StorageNotice>{storageWarning}</StorageNotice>}
            {loadingSavedOrders ? (
              <ActivityIndicator color={red} style={styles.loader} />
            ) : orderRefs.length === 0 ? (
              <Text style={styles.emptyText}>Você ainda não tem pedidos salvos neste aparelho.</Text>
            ) : (
              <>
                <Text style={styles.sectionTitle}>
                  Em andamento ({activeOrderRefs.length})
                </Text>
                {activeOrderRefs.length > 0 ? (
                  activeOrderRefs.map((order) => (
                    <OrderSummaryCard
                      key={order.id}
                      reference={order}
                      order={trackedOrders[order.id]}
                      error={trackingErrors[order.id]}
                      onPress={() => navigateTo('tracking', order.id)}
                    />
                  ))
                ) : (
                  <Text style={styles.emptyText}>Nenhum pedido em andamento.</Text>
                )}
                <Text style={[styles.sectionTitle, styles.historyTitle]}>
                  Entregues ({deliveredOrderRefs.length})
                </Text>
                {deliveredOrderRefs.length > 0 ? (
                  deliveredOrderRefs.map((order) => (
                    <OrderSummaryCard
                      key={order.id}
                      reference={order}
                      order={trackedOrders[order.id]}
                      error={trackingErrors[order.id]}
                      onPress={() => navigateTo('tracking', order.id)}
                    />
                  ))
                ) : (
                  <Text style={styles.emptyText}>Seus pedidos entregues aparecerão aqui.</Text>
                )}
              </>
            )}
          </ScrollView>
        )}

        {screen === 'checkout' && (
          <ScrollView contentContainerStyle={styles.page}>
            <BackButton onPress={() => navigateTo('menu')} />
            <Text style={styles.eyebrow}>SEU PEDIDO</Text>
            <Text style={styles.title}>Confere seu pedido</Text>
            <Text style={styles.subtitle}>Tudo certo? A gente já pode preparar.</Text>
            <View style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>Seus escolhidos</Text>
              {cartItems.map((product) => (
                <View key={product.id} style={styles.checkoutItem}>
                  <Text style={styles.checkoutEmoji}>{productEmoji[product.slug] ?? '🍽️'}</Text>
                  <View style={styles.flex}>
                    <Text style={styles.productName}>
                      {cart[product.id]}× {product.name}
                    </Text>
                    <Text style={styles.productDescription}>{money(product.price)} cada</Text>
                  </View>
                  <Text style={styles.productName}>{money(product.price * cart[product.id])}</Text>
                  <View style={styles.quantityControl}>
                    <QuantityButton title="−" onPress={() => changeQuantity(product.id, -1)} />
                    <Text style={styles.quantityText}>{cart[product.id]}</Text>
                    <QuantityButton title="+" onPress={() => changeQuantity(product.id, 1)} />
                  </View>
                </View>
              ))}
            </View>
            <Text style={styles.sectionTitle}>Para quem é o pedido?</Text>
            <TextInput
              accessibilityLabel="Seu nome"
              placeholder="Seu nome"
              placeholderTextColor="#9b9188"
              maxLength={80}
              value={customerName}
              onChangeText={setCustomerName}
              style={styles.input}
            />
            <TextInput
              accessibilityLabel="Observação opcional"
              placeholder="Observação (opcional)"
              placeholderTextColor="#9b9188"
              maxLength={300}
              value={observation}
              onChangeText={setObservation}
              style={[styles.input, styles.multilineInput]}
              multiline
            />
            <View style={styles.pickupNotice}>
              <Text style={styles.productEmoji}>💳</Text>
              <View style={styles.flex}>
                <Text style={styles.productName}>Pagamento na retirada</Text>
                <Text style={styles.productDescription}>Pague no balcão ao buscar seu lanche.</Text>
              </View>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.sectionTitle}>{itemCount} itens · Total</Text>
              <Text style={styles.total}>{money(total)}</Text>
            </View>
            {!!error && <ErrorText>{error}</ErrorText>}
            <PrimaryButton
              title={submitting ? 'Enviando pedido…' : 'Confirmar pedido   ✓'}
              disabled={submitting || !customerName.trim() || itemCount === 0 || !isSupabaseConfigured}
              onPress={() => void submitOrder()}
            />
          </ScrollView>
        )}

        {screen === 'tracking' && (
          <ScrollView contentContainerStyle={styles.page}>
            <BackButton onPress={() => navigateTo('orders')} />
            <Text style={styles.eyebrow}>ACOMPANHAR</Text>
            <Text style={styles.title}>Já estamos caprichando!</Text>
            <Text style={styles.subtitle}>Seu pedido está nas mãos da nossa equipe.</Text>
            <View style={styles.orderHero}>
              <Text style={styles.orderHeroLabel}>SEU PEDIDO</Text>
              <Text style={styles.orderNumber}>
                #{String(selectedOrder?.order_number ?? selectedOrderRef?.order_number ?? '…').padStart(3, '0')}
              </Text>
              <Text style={styles.orderStatus}>
                {selectedOrder
                  ? statusNames[selectedOrder.status]
                  : selectedOrderError || 'Atualizando pedido…'}
              </Text>
              <Text style={styles.orderName}>
                {selectedOrder?.customer_name ?? customerName}
              </Text>
            </View>
            {!orderId && <ErrorText>Selecione um pedido na sua lista para acompanhar.</ErrorText>}
            <View style={styles.timeline}>
              {(['pending', 'preparing', 'ready', 'delivered'] as OrderStatus[]).map(
                (status, index) => {
                  const order = ['pending', 'preparing', 'ready', 'delivered'];
                  const currentIndex = selectedOrder ? order.indexOf(selectedOrder.status) : -1;
                  const reached = index <= currentIndex;
                  return (
                    <View key={status} style={styles.timelineRow}>
                      <View style={[styles.timelineDot, reached && styles.timelineDotActive]}>
                        <Text style={styles.timelineIcon}>{reached ? '✓' : '·'}</Text>
                      </View>
                      <View style={styles.timelineCopy}>
                        <Text style={styles.timelineTitle}>{statusNames[status]}</Text>
                        <Text style={styles.productDescription}>
                          {index === 0 && 'Pedido recebido'}
                          {index === 1 && 'Na cozinha da cantina'}
                          {index === 2 && 'Próxima etapa: aguarde para retirar'}
                          {index === 3 && 'Pedido entregue'}
                        </Text>
                      </View>
                    </View>
                  );
                },
              )}
            </View>
            {selectedOrder && (
              <View style={styles.sectionCard}>
                {selectedOrder.items.map((item) => (
                  <View key={item.product_name} style={styles.checkoutItem}>
                    <View style={styles.quantityBadge}>
                      <Text style={styles.quantityText}>{item.quantity}×</Text>
                    </View>
                    <Text style={[styles.productName, styles.flex]}>{item.product_name}</Text>
                    <Text style={styles.productName}>{money(item.line_total)}</Text>
                  </View>
                ))}
                <View style={styles.totalRow}>
                  <Text style={styles.productDescription}>Pagamento na retirada</Text>
                  <Text style={styles.productName}>{money(selectedOrder.total_amount)}</Text>
                </View>
              </View>
            )}
            {!!selectedOrderError && <ErrorText>{selectedOrderError}</ErrorText>}
            {!!storageWarning && <StorageNotice>{storageWarning}</StorageNotice>}
            <Text style={styles.pickupCopy}>⌖  Quando estiver pronto, retire no balcão da cantina.</Text>
            <PrimaryButton title="Voltar aos pedidos   →" onPress={() => navigateTo('orders')} />
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function resolveScreen(step: string | undefined): Screen {
  return step === 'menu' || step === 'orders' || step === 'checkout' || step === 'tracking'
    ? step
    : 'welcome';
}

function parseCreateOrderResult(value: unknown): CreateOrderResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const result = value as { id?: unknown; order_number?: unknown };
  if (typeof result.id !== 'string' || typeof result.order_number !== 'number') return null;
  if (!Number.isInteger(result.order_number)) return null;
  return { id: result.id, order_number: result.order_number };
}

function messageOf(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : fallback;
}

function Brand() {
  return (
    <View style={styles.brandRow}>
      <View style={styles.brandMark}>
        <Text style={styles.brandMarkText}>SENAI</Text>
      </View>
      <Text style={styles.brandName}>Lanches</Text>
      <View style={styles.openBadge}>
        <View style={styles.openDot} />
        <Text style={styles.openText}>Aberto</Text>
      </View>
    </View>
  );
}

function PrimaryButton({
  title,
  onPress,
  disabled = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.primaryButton, disabled && styles.buttonDisabled]}
    >
      <Text style={styles.primaryButtonText}>{title}</Text>
    </Pressable>
  );
}

function CategoryChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]}>
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function QuantityButton({ title, onPress }: { title: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.quantityButton}>
      <Text style={styles.quantityButtonText}>{title}</Text>
    </Pressable>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.backButton}>
      <Text style={styles.backText}>‹</Text>
    </Pressable>
  );
}

function ConfigNotice() {
  return (
    <View style={styles.notice}>
      <Text style={styles.noticeText}>
        Configure as variáveis EXPO_PUBLIC_SUPABASE_URL e EXPO_PUBLIC_SUPABASE_ANON_KEY para
        carregar o cardápio e enviar pedidos.
      </Text>
    </View>
  );
}

function ErrorText({ children }: { children: string }) {
  return <Text style={styles.errorText}>{children}</Text>;
}

function StorageNotice({ children }: { children: string }) {
  return (
    <View style={styles.storageNotice}>
      <Text style={styles.storageNoticeText}>{children}</Text>
    </View>
  );
}

function OrderSummaryCard({
  reference,
  order,
  error,
  onPress,
}: {
  reference: SavedOrderRef;
  order?: TrackedOrder;
  error?: string;
  onPress: () => void;
}) {
  const itemSummary = order?.items
    .map((item) => `${item.quantity}× ${item.product_name}`)
    .join('  ·  ');

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={styles.orderSummaryCard}
    >
      <View style={styles.orderSummaryHeader}>
        <Text style={styles.orderSummaryNumber}>
          #{String(order?.order_number ?? reference.order_number).padStart(3, '0')}
        </Text>
        <Text style={styles.orderStatus}>
          {order ? statusNames[order.status] : error ? 'Indisponível' : 'Atualizando…'}
        </Text>
      </View>
      <Text style={error ? styles.errorText : styles.orderSummaryItems}>
        {error || itemSummary || 'Carregando os detalhes do pedido…'}
      </Text>
      <View style={styles.orderSummaryFooter}>
        <Text style={styles.productDescription}>{order?.customer_name ?? ''}</Text>
        <Text style={styles.productName}>
          {order ? money(order.total_amount) : ''}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#faf8f5' },
  flex: { flex: 1 },
  welcome: { flexGrow: 1, padding: 20, paddingTop: 16 },
  page: { flexGrow: 1, padding: 20, paddingTop: 14, paddingBottom: 32 },
  brandRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
  brandMark: { backgroundColor: red, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 2 },
  brandMarkText: { color: '#fff', fontWeight: '900', fontStyle: 'italic', fontSize: 16 },
  brandName: { color: ink, fontWeight: '800', fontSize: 18, marginLeft: 8 },
  openBadge: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 5 },
  openDot: { width: 7, height: 7, borderRadius: 5, backgroundColor: '#288b59' },
  openText: { color: '#28734d', fontSize: 12, fontWeight: '600' },
  hero: {
    height: 242,
    borderRadius: 22,
    backgroundColor: '#e8d8c6',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  heroBadge: {
    position: 'absolute',
    top: 14,
    left: 14,
    backgroundColor: '#fff',
    color: ink,
    overflow: 'hidden',
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 11,
    fontWeight: '800',
  },
  heroFood: { fontSize: 102 },
  heroCaption: {
    position: 'absolute',
    bottom: 14,
    left: 14,
    backgroundColor: red,
    color: '#fff',
    borderRadius: 12,
    overflow: 'hidden',
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontWeight: '700',
  },
  welcomeTitle: { fontSize: 30, lineHeight: 34, color: ink, fontWeight: '900', letterSpacing: -1 },
  accent: { color: red },
  welcomeDescription: { color: muted, fontSize: 14, lineHeight: 21, marginTop: 12, maxWidth: 350 },
  welcomeFooter: { marginTop: 'auto', paddingTop: 32 },
  hours: { color: muted, fontSize: 11, textAlign: 'center', marginBottom: 14 },
  primaryButton: {
    minHeight: 52,
    backgroundColor: red,
    borderRadius: 10,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  buttonDisabled: { opacity: 0.5 },
  eyebrow: {
    color: muted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.1,
    marginTop: 10,
    marginBottom: 6,
  },
  title: { color: ink, fontWeight: '900', fontSize: 27, letterSpacing: -0.8, lineHeight: 32 },
  subtitle: { color: muted, fontSize: 13, marginTop: 3, marginBottom: 18 },
  chipRow: { flexGrow: 0, marginBottom: 12 },
  chip: {
    borderWidth: 1,
    borderColor: '#e4ddd5',
    borderRadius: 20,
    paddingHorizontal: 15,
    paddingVertical: 9,
    marginRight: 7,
    backgroundColor: '#fff',
  },
  chipSelected: { backgroundColor: red, borderColor: red },
  chipText: { color: muted, fontSize: 12, fontWeight: '600' },
  chipTextSelected: { color: '#fff' },
  resumeTracking: {
    borderWidth: 1,
    borderColor: '#f0d0ca',
    borderRadius: 10,
    padding: 11,
    marginBottom: 12,
    backgroundColor: '#fff0ed',
  },
  resumeTrackingText: { color: red, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  storageNotice: {
    borderWidth: 1,
    borderColor: '#ead9a8',
    backgroundColor: '#fff8df',
    padding: 10,
    borderRadius: 9,
    marginVertical: 8,
  },
  storageNoticeText: { color: '#765b13', fontSize: 12, lineHeight: 17 },
  productCard: {
    minHeight: 90,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#eee8e0',
    borderRadius: 15,
    padding: 9,
    marginBottom: 9,
  },
  productArt: {
    width: 70,
    height: 70,
    borderRadius: 11,
    backgroundColor: '#f0e5d8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  productEmoji: { fontSize: 34 },
  productInfo: { flex: 1, paddingHorizontal: 10 },
  productName: { color: ink, fontSize: 13, fontWeight: '800' },
  productDescription: { color: muted, fontSize: 11, marginTop: 4 },
  productPrice: { color: ink, fontSize: 13, fontWeight: '800', marginTop: 6 },
  addButton: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#fff0ed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  addButtonText: { color: red, fontSize: 23, lineHeight: 26 },
  loader: { marginVertical: 50 },
  emptyText: { color: muted, paddingVertical: 28, textAlign: 'center' },
  historyTitle: { marginTop: 16 },
  orderSummaryCard: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#eee8e0',
    borderRadius: 13,
    padding: 13,
    marginBottom: 9,
  },
  orderSummaryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  orderSummaryNumber: { color: ink, fontSize: 17, fontWeight: '900' },
  orderSummaryItems: { color: muted, fontSize: 12, lineHeight: 18 },
  orderSummaryFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  footnote: { color: muted, textAlign: 'center', fontSize: 10, marginTop: 10, marginBottom: 72 },
  stickyBar: { padding: 14, backgroundColor: '#faf8f5', borderTopWidth: 1, borderTopColor: '#eee8e0' },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: '#fff',
    justifyContent: 'center',
    paddingLeft: 10,
    marginBottom: 10,
  },
  backText: { color: ink, fontSize: 27, lineHeight: 30 },
  sectionCard: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#eee8e0',
    borderRadius: 15,
    padding: 14,
    marginBottom: 18,
  },
  sectionTitle: { color: ink, fontSize: 14, fontWeight: '800', marginBottom: 10 },
  checkoutItem: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 8 },
  checkoutEmoji: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#f5eee5',
    textAlign: 'center',
    textAlignVertical: 'center',
    fontSize: 24,
    overflow: 'hidden',
  },
  quantityControl: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 4 },
  quantityButton: {
    width: 25,
    height: 25,
    backgroundColor: '#fff0ed',
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quantityButtonText: { color: red, fontSize: 17, fontWeight: '700', lineHeight: 20 },
  quantityText: { color: ink, fontSize: 12, fontWeight: '700' },
  input: {
    minHeight: 46,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e8e0d7',
    backgroundColor: '#fff',
    paddingHorizontal: 12,
    color: ink,
    marginBottom: 9,
  },
  multilineInput: { minHeight: 65, textAlignVertical: 'top', paddingTop: 12 },
  pickupNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#fff0ed',
    borderWidth: 1,
    borderColor: '#f3d4ce',
    padding: 12,
    borderRadius: 11,
    marginTop: 6,
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderColor: '#eee8e0',
    paddingTop: 13,
    marginTop: 14,
    marginBottom: 13,
  },
  total: { color: ink, fontSize: 21, fontWeight: '900' },
  orderHero: {
    backgroundColor: '#30251f',
    borderRadius: 18,
    padding: 20,
    alignItems: 'center',
    marginVertical: 12,
  },
  orderHeroLabel: { color: '#e8d9cb', fontSize: 10, letterSpacing: 1.5 },
  orderNumber: { color: '#fff', fontSize: 45, fontWeight: '900', marginVertical: 2 },
  orderStatus: {
    color: '#79520a',
    backgroundColor: '#fff0c8',
    borderRadius: 14,
    overflow: 'hidden',
    paddingHorizontal: 11,
    paddingVertical: 5,
    fontSize: 12,
    fontWeight: '700',
  },
  orderName: { color: '#e8d9cb', fontSize: 11, marginTop: 12 },
  timeline: { marginVertical: 10 },
  timelineRow: { flexDirection: 'row', alignItems: 'center', minHeight: 52 },
  timelineDot: {
    width: 28,
    height: 28,
    backgroundColor: '#f2eee9',
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
  },
  timelineDotActive: { backgroundColor: '#e2f2e9' },
  timelineIcon: { color: '#26774f', fontWeight: '900' },
  timelineCopy: { flex: 1 },
  timelineTitle: { color: ink, fontSize: 12, fontWeight: '700' },
  quantityBadge: {
    backgroundColor: '#f5eee5',
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  pickupCopy: { color: muted, fontSize: 12, lineHeight: 18, marginVertical: 14 },
  notice: { borderWidth: 1, borderColor: '#f3d4ce', backgroundColor: '#fff0ed', padding: 10, borderRadius: 9, marginVertical: 8 },
  noticeText: { color: '#8a332b', fontSize: 12, lineHeight: 17 },
  errorText: { color: '#b42318', fontSize: 12, marginVertical: 9 },
});
