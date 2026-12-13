package com.assetmanagement.app.data

/**
 * Expense categories under their major group, in the order set on the web: groups by their order, then each
 * group's categories by theirs. A category without a group goes under 기타.
 */
fun groupCategories(categories: List<CategoryOption>): List<Pair<String, List<CategoryOption>>> =
    categories.groupBy { it.group ?: "기타" }.entries
        .sortedWith(compareBy<Map.Entry<String, List<CategoryOption>>> { e -> e.value.minOf { it.group_order ?: Int.MAX_VALUE } }.thenBy { it.key })
        .map { (group, items) -> group to items.sortedWith(compareBy<CategoryOption> { it.sort_order ?: Int.MAX_VALUE }.thenBy { it.name }) }
