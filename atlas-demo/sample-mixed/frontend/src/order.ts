export interface Order {
  id: number;
  status: string;
}

export async function createOrder(id: number): Promise<Order> {
  const res = await fetch("/api/orders/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return res.json();
}
