import UIKit

final class CalendarController: PageController, UICollectionViewDelegate {
    private let strip = WeekStrip()
    private let start = Calendar.current.date(byAdding: .day, value: -7, to: Calendar.current.dateInterval(of: .weekOfYear, for: .now)!.start)!
    private let span = 42
    private var events: [AgendaEntry]?
    private var source: UICollectionViewDiffableDataSource<Date, Item>!
    private var placed = false, jumping = false

    private nonisolated enum Item: Hashable { case event(AgendaEntry, Date), free(Date) }

    override var isEmpty: Bool { events == nil }

    override func makeLayout() -> UICollectionViewLayout {
        UICollectionViewCompositionalLayout { _, environment in
            var config = UICollectionLayoutListConfiguration(appearance: .plain)
            config.backgroundColor = .clear
            config.showsSeparators = false
            config.headerMode = .supplementary
            let section = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
            // 顶上已经有周条，日期标题不再悬停
            section.boundarySupplementaryItems.forEach { $0.pinToVisibleBounds = false }
            section.contentInsets.bottom = 8
            return section
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "日历"
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "今天", primaryAction: UIAction { [weak self] _ in self?.jump(Calendar.current.startOfDay(for: .now), true) })
        list.delegate = self

        strip.show(from: start, days: span)
        strip.onPick = { [weak self] in self?.jump($0, true) }
        strip.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(strip)
        NSLayoutConstraint.activate([
            strip.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            strip.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            strip.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            strip.heightAnchor.constraint(equalToConstant: 76)
        ])
        list.contentInset.top = 76
        list.verticalScrollIndicatorInsets.top = 76
        let edge = UIScrollEdgeElementContainerInteraction()
        edge.scrollView = list
        edge.edge = .top
        strip.addInteraction(edge)
        list.topEdgeEffect.style = .hard

        let row = UICollectionView.CellRegistration<EventCell, Item> { cell, _, item in
            if case .event(let e, let day) = item { cell.show(e, day) } else { cell.showFree() }
        }
        source = .init(collectionView: list) { list, path, item in list.dequeueConfiguredReusableCell(using: row, for: path, item: item) }
        let header = UICollectionView.SupplementaryRegistration<HeaderView>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            guard let day = self?.source.sectionIdentifier(for: path.section) else { return }
            let today = Calendar.current.isDateInToday(day)
            view.label.font = .text(.headline)
            view.label.textColor = today ? Theme.accent : Theme.fg
            view.label.text = (today ? "今天，" : "") + day.formatted(.dateTime.month().day().weekday(.wide).locale(Locale(identifier: "zh_CN")))
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }
    }

    override func load() async throws {
        let end = Calendar.current.date(byAdding: .day, value: span, to: start)!
        try await API.shared.load("/api/calendar/agenda", ["fromIso": start.ISO8601Format(), "toIso": end.ISO8601Format(), "sources": "mail", "tz": TimeZone.current.identifier], as: [AgendaEntry].self) { rows, _ in
            guard rows != events else { return }
            events = rows
            apply()
        }
    }

    private func apply() {
        let calendar = Calendar.current, today = calendar.startOfDay(for: .now)
        var shot = NSDiffableDataSourceSnapshot<Date, Item>()
        var busy: Set<Date> = []
        for i in 0..<span {
            let day = calendar.date(byAdding: .day, value: i, to: start)!, next = calendar.date(byAdding: .day, value: 1, to: day)!
            let mine = (events ?? []).filter { $0.start < next && ($0.end > day || $0.start >= day) }.sorted { ($0.allDay ? 0 : 1, $0.start) < ($1.allDay ? 0 : 1, $1.start) }
            guard !mine.isEmpty || day == today else { continue }
            if !mine.isEmpty { busy.insert(day) }
            shot.appendSections([day])
            shot.appendItems(mine.isEmpty ? [.free(day)] : mine.map { .event($0, day) })
        }
        strip.busy = busy
        source.apply(shot, animatingDifferences: false)
        settle()
        list.layoutIfNeeded()
        if !placed { placed = true; jump(today, false) }
    }

    private func jump(_ day: Date, _ animated: Bool) {
        strip.selected = day
        let days = source.snapshot().sectionIdentifiers
        guard let i = days.firstIndex(where: { $0 >= day }) ?? days.indices.last,
              let frame = list.layoutAttributesForSupplementaryElement(ofKind: UICollectionView.elementKindSectionHeader, at: IndexPath(item: 0, section: i))?.frame,
              let first = list.layoutAttributesForItem(at: IndexPath(item: 0, section: i))?.frame else { return }
        let limit = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height
        let y = max(-list.adjustedContentInset.top, min(first.minY - frame.height - list.adjustedContentInset.top, limit))
        jumping = animated && abs(y - list.contentOffset.y) > 1
        list.setContentOffset(CGPoint(x: 0, y: y), animated: animated)
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard placed, !jumping, scrollView.isTracking || scrollView.isDecelerating,
              let path = list.indexPathForItem(at: CGPoint(x: 40, y: scrollView.contentOffset.y + scrollView.adjustedContentInset.top + 50)),
              let day = source.sectionIdentifier(for: path.section), strip.selected != day else { return }
        strip.selected = day
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { jumping = false }
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { jumping = false }
    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool { false }
}

/// 顶部的一周，左右滑换周。
final class WeekStrip: UIView, UICollectionViewDataSource, UICollectionViewDelegateFlowLayout {
    private let grid: UICollectionView = {
        let layout = UICollectionViewFlowLayout()
        layout.scrollDirection = .horizontal
        layout.minimumLineSpacing = 0
        layout.minimumInteritemSpacing = 0
        return UICollectionView(frame: .zero, collectionViewLayout: layout)
    }()
    private var days: [Date] = []
    var onPick: ((Date) -> Void)?
    var busy: Set<Date> = [] { didSet { grid.reloadData() } }
    var selected = Calendar.current.startOfDay(for: .now) { didSet { if selected != oldValue { grid.reloadData(); reveal(true) } } }

    init() {
        super.init(frame: .zero)
        grid.backgroundColor = .clear
        grid.isPagingEnabled = true
        grid.showsHorizontalScrollIndicator = false
        grid.dataSource = self
        grid.delegate = self
        grid.register(DayCell.self, forCellWithReuseIdentifier: "d")
        fill(grid)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(from start: Date, days count: Int) {
        days = (0..<count).map { Calendar.current.date(byAdding: .day, value: $0, to: start)! }
        grid.reloadData()
    }

    override func layoutSubviews() { super.layoutSubviews(); grid.collectionViewLayout.invalidateLayout(); grid.layoutIfNeeded(); reveal(false) }

    private func reveal(_ animated: Bool) {
        guard let i = days.firstIndex(of: selected), bounds.width > 0 else { return }
        let x = CGFloat(i / 7) * bounds.width
        if abs(grid.contentOffset.x - x) > 1 { grid.setContentOffset(CGPoint(x: x, y: 0), animated: animated) }
    }

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int { days.count }
    func collectionView(_ collectionView: UICollectionView, layout: UICollectionViewLayout, sizeForItemAt path: IndexPath) -> CGSize {
        // 七格正好铺满一屏，除不尽的零头分给前几格
        let whole = floor(bounds.width / 7), extra = bounds.width - whole * 7
        return CGSize(width: path.item % 7 == 0 ? whole + extra : whole, height: bounds.height)
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "d", for: path) as! DayCell
        cell.show(days[path.item], selected: days[path.item] == selected, busy: busy.contains(days[path.item]))
        return cell
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        UISelectionFeedbackGenerator().selectionChanged()
        onPick?(days[path.item])
    }

    private final class DayCell: UICollectionViewCell {
        private let week = UILabel("", .systemFont(ofSize: 12, weight: .medium), Theme.fg3), day = UILabel("", .systemFont(ofSize: 17, weight: .semibold)), ring = UIView(), dot = UIView()

        override init(frame: CGRect) {
            super.init(frame: frame)
            week.textAlignment = .center
            ring.size(36, 36)
            ring.layer.cornerRadius = 18
            day.translatesAutoresizingMaskIntoConstraints = false
            ring.addSubview(day)
            dot.size(5, 5)
            dot.layer.cornerRadius = 2.5
            NSLayoutConstraint.activate([day.centerXAnchor.constraint(equalTo: ring.centerXAnchor), day.centerYAnchor.constraint(equalTo: ring.centerYAnchor)])
            contentView.fill(UIStackView(.vertical, 2, .center, [week, ring, dot, UIView()]), .init(top: 2, leading: 0, bottom: 0, trailing: 0))
            isAccessibilityElement = true
            accessibilityTraits = .button
        }

        required init?(coder: NSCoder) { fatalError() }

        func show(_ date: Date, selected: Bool, busy: Bool) {
            let today = Calendar.current.isDateInToday(date)
            week.text = ["日", "一", "二", "三", "四", "五", "六"][Calendar.current.component(.weekday, from: date) - 1]
            day.text = "\(Calendar.current.component(.day, from: date))"
            day.textColor = selected ? Theme.canvas : today ? Theme.accent : Theme.fg
            ring.backgroundColor = selected ? (today ? Theme.accent : Theme.fg) : .clear
            dot.backgroundColor = busy ? Theme.fg3 : .clear
            accessibilityLabel = date.formatted(.dateTime.month().day().weekday(.wide).locale(Locale(identifier: "zh_CN"))) + (busy ? "，有日程" : "")
        }
    }
}

final class EventCell: UICollectionViewListCell {
    private let from = UILabel("", .text(.subheadline, .semibold)), to = UILabel("", .text(.footnote), Theme.fg3)
    private let title = UILabel("", .text(.callout, .medium), lines: 2), place = UILabel("", .text(.footnote), Theme.fg3), box = UIView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundConfiguration = .clear()
        let times = UIStackView(.vertical, 1, .fill, [from, to])
        times.widthAnchor.constraint(greaterThanOrEqualToConstant: 50).isActive = true
        for label in [from, to] { label.hug() }
        box.layer.cornerRadius = 14
        box.layer.cornerCurve = .continuous
        box.fill(UIStackView(.horizontal, 14, .top, [times, UIStackView(.vertical, 2, .fill, [title, place])]), .init(top: 12, leading: 14, bottom: 12, trailing: 14))
        contentView.fill(box, .init(top: 3, leading: 16, bottom: 3, trailing: 16))
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ e: AgendaEntry, _ day: Date) {
        from.text = e.allDay ? "全天" : e.start < day ? "接昨天" : Dates.clock(e.start)
        to.text = e.allDay ? nil : Dates.clock(e.end)
        to.isHidden = e.allDay
        title.text = e.title.isEmpty ? "（没有标题）" : e.title
        place.text = e.calendarName
        place.isHidden = (e.calendarName ?? "").isEmpty
        let over = e.end < .now, now = !e.allDay && e.start <= .now && e.end > .now
        box.backgroundColor = now ? Theme.accent.withAlphaComponent(0.13) : Theme.card
        for label in [title, from] { label.textColor = over ? Theme.fg3 : Theme.fg }
    }

    func showFree() {
        from.text = "没有安排"
        to.isHidden = true
        title.text = ""
        place.isHidden = true
        box.backgroundColor = .clear
        from.textColor = Theme.fg3
    }
}
