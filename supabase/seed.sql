insert into public.categories (name, slug)
values
  ('Lanches', 'lanches'),
  ('Acompanhamentos', 'acompanhamentos'),
  ('Bebidas', 'bebidas')
on conflict (slug) do nothing;

insert into public.products (category_id, name, slug, description, price)
select category.id, product.name, product.slug, product.description, product.price
from (values
  ('lanches', 'Hambúrguer artesanal', 'hamburguer-artesanal', 'Carne, queijo, alface e tomate.', 18.00::numeric),
  ('lanches', 'X-Bacon', 'x-bacon', 'Hambúrguer, queijo e bacon crocante.', 22.00::numeric),
  ('lanches', 'X-Salada', 'x-salada', 'Hambúrguer, queijo, alface e tomate.', 19.00::numeric),
  ('acompanhamentos', 'Batata frita', 'batata-frita', 'Porção individual crocante.', 9.00::numeric),
  ('bebidas', 'Refrigerante', 'refrigerante', 'Lata 350 ml.', 6.00::numeric),
  ('bebidas', 'Suco natural', 'suco-natural', 'Laranja fresca, 300 ml.', 8.00::numeric)
) as product(category_slug, name, slug, description, price)
join public.categories category on category.slug = product.category_slug
on conflict (slug) do nothing;
