// Cookidoo's "Kategoria" filter: Algolia facet `categories.id` values and the Polish labels cookidoo.pl shows,
// in Cookidoo's order. Ids missing from this table (Cookidoo adds categories now and then) are ignored by the app.
export interface Category {
  id: string;
  name: string;
}

export const categories: readonly Category[] = [
  { id: "VrkNavCategory-RPF-001", name: "Przystawki i sałatki" },
  { id: "VrkNavCategory-RPF-002", name: "Zupy" },
  { id: "VrkNavCategory-RPF-003", name: "Makarony i dania z ryżu" },
  { id: "VrkNavCategory-RPF-004", name: "Dania główne – mięsne" },
  { id: "VrkNavCategory-RPF-005", name: "Dania główne – rybne" },
  { id: "VrkNavCategory-RPF-006", name: "Dania główne – wegetariańskie" },
  { id: "VrkNavCategory-RPF-007", name: "Dania główne – inne" },
  { id: "VrkNavCategory-RPF-008", name: "Dodatki" },
  { id: "VrkNavCategory-RPF-009", name: "Sosy, dipy i pasty – słodkie" },
  { id: "VrkNavCategory-RPF-011", name: "Desery i słodycze" },
  { id: "VrkNavCategory-RPF-012", name: "Wypieki – wytrawne" },
  { id: "VrkNavCategory-RPF-013", name: "Wypieki – słodkie" },
  { id: "VrkNavCategory-RPF-014", name: "Pieczywo" },
  { id: "VrkNavCategory-RPF-015", name: "Napoje" },
  { id: "VrkNavCategory-RPF-016", name: "Przepisy podstawowe" },
  { id: "VrkNavCategory-RPF-017", name: "Jedzenie dla niemowląt" },
  { id: "VrkNavCategory-RPF-018", name: "Sosy, dipy i pasty – wytrawne" },
  { id: "VrkNavCategory-RPF-019", name: "Śniadanie" },
  { id: "VrkNavCategory-RPF-020", name: "Przekąski" },
  { id: "VrkNavigationCategory-rpf-000001303095", name: "Pełne menu" },
];
