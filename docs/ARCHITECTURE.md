# Architecture de Cube Family

## Principe

Le dépôt GitHub contient le **code de référence**. Notion contient les
décisions, demandes, priorités et comptes rendus. La publication du site
est une opération distincte d'une fusion GitHub.

L'objectif est de faire évoluer **un moteur partagé** pour navigateur,
PC et mobile, plutôt que de maintenir des versions du gameplay divergentes.

## Découpage du code

- `src/main.ts` : démarrage et coordination, sans y concentrer toute
  la logique métier des nouveautés.
- `src/world/world-registry.ts` : liste locale des mondes nommés, découverte non destructive des anciennes sauvegardes, création à graine unique, renommage et suppression explicite hors monde actif. Les fichiers player/edits/forteresse restent identifiés par graine ; les mondes en ligne exigent un stockage serveur distinct.
- `src/world/world-transfer.ts` : export JSON local et import contrôlé des sauvegardes de joueur, modifications du terrain et forteresse ; refuse les graines occupées et limite la taille des fichiers. Aucun envoi réseau.
- `src/world/save-storage.ts` : signale les erreurs des sauvegardes en jeu, retente les écritures interrompues et protège les clés illisibles contre la réécriture automatique. `src/ui/save-warning.ts` affiche la cause en français ou en anglais. L’export du monde en cours exige que les données exportées soient à jour.
- `src/world/` : génération, blocs, chunks, sauvegardes et formats stables.
- `src/player/` et `src/input/` : déplacements, physiques et commandes.
- `src/game/` : règles des créatures, montures, équipement, recettes et combats.
  Le module `equipment.ts` isole les nouveaux effets d'armes et de défense.
- `src/game/first-night.ts` : objectifs et détection de l'abri de La Première Nuit. La progression et la carte sont des champs optionnels de la sauvegarde du joueur. `watchers-ruin.ts` génère la ruine au chargement des chunks en respectant les modifications du joueur. Le panneau localisé est dans `src/ui/first-night-panel.ts`.
- `src/render/` : modèles 3D, WebGL et solution de repli CPU.
  `equipment-models.ts` charge localement les GLB d'équipements à la demande.
  `asset-creature-model.ts` anime les volumes des GLB de la vache, du zombie mineur et du Titan dans le rendu des créatures. Leur [fiche](CREATURES_VOXEL.md) décrit la conversion et les règles d'apparition.
- `src/ui/`, `src/i18n.ts` : HUD, menus, accès tactile et traductions.
- `src/audio/` : sons.
- `assets/3d/` : fichiers de modèles, fiches, scripts et `INDEX.json`.
- `docs/catalogues/` : listes descriptives des créatures et équipements.
- `desktop/` et `mobile/` : emballages natifs, pas des forks du moteur.
- `scripts/` et `.github/workflows/` : vérifications et contrôle qualité, dont `scripts/device-layout-check.mjs` pour les formats tactiles simulés. Le statut des plateformes et limites des émulations sont consignés dans [TESTS_MULTISUPPORT.md](TESTS_MULTISUPPORT.md).

## Règles de conception

1. Étudier l'existant et localiser les responsabilités avant de coder.
2. Une règle de jeu doit résider dans son module métier, pas dans un
   composant visuel ou un nouveau fichier géant.
3. Ne dupliquer ni les règles ni les données. Extraire des fonctions
   testables et réutiliser les types et constantes existants.
4. Ajouter un test ciblé pour toute nouvelle mécanique ou correction.
   Faire des tests de non-régression sur les fonctions partagées.
5. Préserver les modes Créatif et Aventure, les sauvegardes, le rendu CPU,
   la génération déterministe et le fonctionnement hors ligne.
6. Éviter les chargements réseau non essentiels et le travail lourd sur
   le fil principal, surtout sur téléphone.
7. Conserver les licences et crédits du moteur amont ; n'intégrer que
   des modèles et des ressources pour lesquels les droits sont établis.
8. Un identifiant enregistré dans une sauvegarde ne se renomme pas sans
   migration explicite et testée.

## Ajouter une créature

1. Créer ou mettre à jour la fiche Notion et spécifier le comportement :
   passif/hostile, apparition, vie, dégâts, butin, animations, interactions.
2. Préparer un sous-dossier `assets/3d/<id>/` avec fiche, modèle et
   provenance, puis enregistrer l'asset dans `assets/3d/INDEX.json`.
3. Répertorier la créature dans `docs/catalogues/creatures.json`,
   état `asset_only` avant l'intégration.
4. Ajouter comportement, collisions, IA et logique dans `src/game/` ;
   créer un modèle compatible dans `src/render/`.
5. Ajouter contrôles, animation, audio et rendu adapté PC/mobile si besoin.
6. Vérifier jour/nuit, sauvegardes, performances, WebGL et rendu de secours.
7. Passer à `integrated_in_code` **seulement après preuve dans le dépôt**.
8. Lier la PR et les tests à Notion ; après publication vérifiée, noter
   séparément l'URL et la version effectivement déployée.

## Ajouter un équipement

1. Définir son usage, sa recette, son comportement et son rendu en main.
2. Étendre `src/game/items.ts` sans altérer les identifiants existants.
3. Adapter `src/ui/inventory.ts`, la hotbar, les commandes et la traduction.
4. Intégrer un modèle dans `assets/3d/` et `src/render/` si nécessaire.
5. Mettre à jour `docs/catalogues/equipements.json` et les tests.
6. Tester l'objet équipé, déséquipé, changé, sauvegardé et rechargé
   sur ordinateur et écran tactile.
7. Ne pas confondre « item codé », « visible en main » et « publié ».

## Références

- [Instructions des agents](../AGENTS.md)
- [Processus GitHub ↔ Notion](PROCESSUS_GITHUB_NOTION.md)
- [Catalogues](catalogues/README.md)
- [Bibliothèque 3D](../assets/3d/README.md)

## Mini-jeu officiel de défense de forteresse

- `src/game/siege/fortress.ts` choisit le plan à partir de la disposition sauvegardée. Les Cinq Bastions restent jouables dans les mondes qui en contiennent déjà.
- `src/game/siege/ravine-fortress.ts` dessine la Forteresse des Hautes Gorges. `ravine-layout.ts` définit les niveaux du sol et les ouvertures utilisés par le plan, les portes du siège et le trajet des zombies.
- `src/game/siege/fortress-store.ts` garde une référence par graine dans une clé indépendante des sauvegardes existantes et sélectionne une zone non modifiée.
- `src/game/siege/session.ts` gère la simulation solo : préparation, vagues, adversaires, dégâts, tirs et réparations. Les autres modes ne dépendent pas de ces règles.
- `src/render/siege-zombie-model.ts` réutilise le modèle de créatures WebGL et le rendu CPU, sans ressource distante.
- `src/ui/siege-panel.ts` fournit les commandes clavier, souris et tactile. `siege-briefing.ts` affiche la ligne à défendre, le délai de repli et les résultats. `siege-result-panel.ts` affiche le bilan et propose de rejouer dans le même monde. `src/main.ts` raccorde les systèmes et suspend le compte à rebours pendant l’armurerie.
- `src/world/edit-store.ts` enregistre les plans en une seule sauvegarde et protège les modifications déjà effectuées par le joueur.
- `src/game/siege/arrows.ts` gère la tension, le déplacement et l’impact des flèches. `defender-combat.ts` gère les attaques sur le joueur et le recul limité par le terrain. `siege-bow-view.ts` et `siege-arrow-view.ts` affichent le tir en WebGL et en rendu CPU. Les PV du défenseur et les armes restent propres à la partie de siège.
- `src/game/siege/armory.ts` gère les pièces temporaires, tarifs et améliorations des armes de siège. `src/ui/siege-armory-panel.ts` affiche les offres localisées. Les achats sont autorisés seulement entre les vagues ; ils ne créent pas d'objets persistants ni de modèles 3D. Voir [la fiche d'armurerie](FORTERESSE_ARMURERIE.md).
- La phase actuelle est solo. Le multijoueur du moteur principal devra disposer d'une autorité serveur et synchroniser joueurs, vagues, zombies, projectiles et dégâts avant toute annonce de mode cinq joueurs.
- `src/game/siege/assault.ts` définit un front unique au sud, les formations de hordes et les portes destructibles. `src/game/siege/gate-overlay.ts` synchronise des blocs temporaires pour les portes avec le streaming, le rendu et les collisions sans enregistrer leur destruction. Voir [Assaut massif au sud](FORTERESSE_ASSAUT_SUD.md).
- Le site public et la version GitHub sont deux états distincts ; Work assurera la publication après validation des tests.
