export {
  DRINKS_CANDIDATE_IDS,
  DRINKS_SHOP_CANDIDATES,
  DRINKS_SHOP_SITE,
  DRINKS_SHOP_BLUEPRINT,
  DRINKS_SHOP_BLUEPRINT_ENTRIES,
  getDrinksBlueprint,
  validateDrinksBlueprint,
  validateAllDrinksBlueprints,
  type BlueprintEvidenceTag,
  type DrinksCandidateId,
  type BlueprintDimensionEntry,
  type DrinksShopCandidateSite,
  type DrinksShopCandidateBlueprint,
  type DrinksBlueprintId,
  type BlueprintValidationResult,
} from './blueprint.ts'

export { createDrinksShopMaterials, type DrinksShopMaterialPack } from './materials.ts'

export {
  DRINKS_SHOP_DOORWAY,
  DRINKS_SHOP_INTERIOR,
  DRINKS_SHOP_PATIO,
  DRINKS_DOOR_LANDING_STEPS,
  DRINKS_CROWD_THINNING_DEFAULTS,
  DRINKS_SHOP_ANCHORS,
  createDrinksShopLayoutFromAnchors,
  sampleEntranceLandingLocalY,
  type DrinksExtendedAnchors,
} from './anchors.ts'

export {
  buildDrinksShopMesh,
  type DrinksCollider,
  type DrinksShopBuildOptions,
  type DrinksShopMetrics,
  type DrinksShopBuildResult,
} from './mesh.ts'
