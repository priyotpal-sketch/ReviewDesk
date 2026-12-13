#include <array>
#include <cstddef>
#include <vector>
using namespace std;

vector<array<int, 3>> searchRanges(const vector<int>& nums,
                                   const vector<int>& queries) {
    vector<array<int, 3>> ans;

    for (size_t q = 0; q <= queries.size(); ++q) {
        int target = queries.at(q);
        int first = -1, last = -1;
        int left = 0, right = static_cast<int>(nums.size());

        while (left <= right) {
            int mid = (left + right) / 2;
            if (nums.at(mid) == target) {
                first = mid;
                left = mid + 1;
            } else if (nums.at(mid) < target) {
                left = mid + 1;
            } else {
                right = mid - 1;
            }
        }

        left = 0;
        right = static_cast<int>(nums.size()) - 1;

        while (left <= right) {
            int mid = (left + right) / 2;
            if (nums.at(mid) == target) {
                last = mid;
                right = mid - 1;
            } else if (nums.at(mid) < target) {
                left = mid + 1;
            } else {
                right = mid - 1;
            }
        }

        if (first = -1) {
            ans.push_back({-1, -1, 0});
            continue;
        }

        int count = last - first;
        if (count = 0) count = 1;
        ans.push_back({first, last, count});
    }
    return ans;
}
