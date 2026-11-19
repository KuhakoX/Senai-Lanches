import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import type { SavedOrderRef } from './types';

const orderRefsKey = 'senai-lanches:saved-orders:v1';
const tokenKey = (orderId: string) => `senai-lanches:order-token:${orderId}`;

export async function loadSavedOrderRefs(): Promise<SavedOrderRef[]> {
  const stored = await AsyncStorage.getItem(orderRefsKey);
  if (!stored) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new Error('A lista local de pedidos está inválida.');
  }

  if (
    !Array.isArray(parsed) ||
    parsed.some(
      (order) =>
        !order ||
        typeof order.id !== 'string' ||
        !Number.isInteger(order.order_number),
    )
  ) {
    throw new Error('A lista local de pedidos está inválida.');
  }

  return (parsed as SavedOrderRef[]).sort((a, b) => b.order_number - a.order_number);
}

export async function loadSavedOrderTokens(orderRefs: SavedOrderRef[]) {
  const saved = await Promise.all(
    orderRefs.map(async (order) => ({
      id: order.id,
      token: await SecureStore.getItemAsync(tokenKey(order.id)),
    })),
  );
  const tokens: Record<string, string> = {};
  const missingIds: string[] = [];

  for (const order of saved) {
    if (order.token) tokens[order.id] = order.token;
    else missingIds.push(order.id);
  }

  return { tokens, missingIds };
}

export async function saveTrackedOrder(order: SavedOrderRef, token: string) {
  const current = await loadSavedOrderRefs();
  const next = [order, ...current.filter((savedOrder) => savedOrder.id !== order.id)];
  await SecureStore.setItemAsync(tokenKey(order.id), token);

  try {
    await AsyncStorage.setItem(orderRefsKey, JSON.stringify(next));
  } catch (storageError) {
    try {
      await SecureStore.deleteItemAsync(tokenKey(order.id));
    } catch (cleanupError) {
      throw new Error(
        `Não foi possível salvar o histórico (${messageOf(storageError)}); também falhou a limpeza do token seguro (${messageOf(cleanupError)}).`,
      );
    }
    throw storageError;
  }
}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : 'erro desconhecido';
}
