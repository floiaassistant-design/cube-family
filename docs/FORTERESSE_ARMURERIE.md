# Forteresse — armurerie et déroulement du siège

## Portée

L’armurerie du siège s’ouvre automatiquement au lancement et après chaque
vague lorsque le joueur se trouve près de la forteresse dans le **monde Libre**.
L’ouverture libère la souris. Le bouton **Reprendre la défense** ferme la
boutique et reprend le compte à rebours. Pendant la préparation et les pauses,
le bouton **Armurerie** rouvre la boutique. Sur PC, **U** permet aussi de
l’ouvrir ou de la fermer avec la souris verrouillée. Les boutons fonctionnent
au toucher.

Le joueur reçoit 100 pièces en début de partie. Les éliminations rapportent
20 pièces (zombie normal), 25 (coureur), 30 (blindé) ou 80 (boss). Chaque
vague terminée rapporte 40 pièces supplémentaires. Aucun paiement réel,
aucune publicité ni aucun accès à un service extérieur.

| Offre             |            Prix | Effet                             |
| ----------------- | --------------: | --------------------------------- |
| Épée renforcée    |             100 | Dégâts de siège 4 → 6             |
| Épée, niveaux 2–4 |  75 / 125 / 175 | 8 / 10 / 12 dégâts                |
| Arc renforcé      |             150 | Dégâts 4 → 6 ; tir plus rapide    |
| Arc, niveaux 2–4  | 100 / 150 / 200 | 7 / 8 / 9 dégâts ; cadence accrue |
| 32 flèches        |              30 | Stock maximal 128                 |

Les pièces et les achats sont limités à **la partie de siège en cours**. Tout
revient à l'état initial lorsqu'une nouvelle partie démarre. Les sauvegardes,
les recettes, les blocs et les objets du monde Libre restent inchangés.

Les achats sont autorisés **pendant les 20 secondes de préparation initiale**
et **les 25 secondes entre les vagues**. Le compte à rebours attend pendant
l’ouverture de la boutique. Les offres épuisées, inaccessibles ou trop chères
restent visibles mais désactivées.

Aux Hautes Gorges, la chute d’un rempart arrête la progression des zombies
pendant **9 secondes**. Le panneau affiche le compte à rebours et la prochaine
ligne à défendre. À la fin, le bilan affiche la vague atteinte, les PV du cristal
et le nombre cumulé d’éliminations, même après une réparation. **Rejouer** ramène le
joueur au point d’entrée, rouvre l’armurerie et réinitialise les portes, les
armes de siège et les ressources de la partie dans le même monde.

## Implémentation modulaire

Pendant un assaut, l’arc s’affiche en première personne. **G** ou **Tirer**
lance une brève animation de tension, puis la flèche traverse le décor.
Les murs arrêtent le tir. Un zombie qui survit à l’impact recule légèrement
quand le sol le permet et garde jusqu’à trois flèches plantées. Les coups
de mêlée montrent temporairement l’épée.

Le défenseur commence avec **20 PV** et en récupère jusqu’à quatre entre les
vagues. Les zombies proches peuvent le frapper s’ils le voient. Les coureurs
et certains zombies quittent le rang pour le poursuivre à courte portée.
Si le défenseur perd tous ses PV, le bilan indique le motif et **Rejouer**
rétablit ses PV dans le même monde.

- `src/game/siege/armory.ts` : monnaie, prix, progression et transactions.
- `src/game/siege/session.ts` : attribution des récompenses, autorisation
  selon la phase, dégâts et cadence réellement améliorés.
- `src/game/siege/arrows.ts` et `defender-combat.ts` : trajectoires, flèches plantées,
  recul et attaques sur le défenseur.
- `src/render/siege-bow-view.ts` et `siege-arrow-view.ts` : arc animé et flèches visibles.
- `src/ui/siege-armory-panel.ts` : boutons localisés et accessibilité.
- `src/ui/siege-panel.ts` et `src/ui/siege-briefing.ts` : phases, compte à rebours, ligne de repli et résumé.
- `src/ui/siege-result-panel.ts` : bilan et boutons de fin de partie.
- `src/main.ts` : seul raccordement à la proximité du joueur et au HUD.

Une arme achetée **ne crée pas un objet permanent** dans le sac, n'a pas
encore de nouveau modèle 3D, n'est pas une recette et ne peut pas être
utilisée hors des vagues. Un vrai système général d'armes et armures
nécessitera des IDs, modèles, recettes, sauvegardes et tests indépendants.

## Contrôles avant fusion et publication

- Tests unitaires : tarifs, fonds insuffisants, doublons, limite de rang,
  limite des flèches, récompenses, dégâts, phases et remise à zéro.
- Test navigateur : ouvrir l’armurerie à la souris, au clavier et au toucher,
  acheter des armes ou des flèches, lire le repli et le bilan, puis rejouer dans
  le même monde sans perdre la forteresse construite.
- GitHub CI exécute Chromium sur ordinateur et émule le tactile. Les essais sur
  appareils physiques sont suivis séparément.
