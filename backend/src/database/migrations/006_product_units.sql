CREATE TABLE product_units (
  name VARCHAR(32) NOT NULL CHECK (name = BTRIM(name) AND name <> '')
);

CREATE UNIQUE INDEX idx_product_units_name ON product_units (LOWER(name));
